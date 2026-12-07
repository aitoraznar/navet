import {
  type ClimateScheduleDocument,
  subscribeClimateSchedules,
} from '@navet/app/services/climate-schedule.service';
import { useCallback, useEffect, useState } from 'react';

type ClimateSchedulesState =
  | { status: 'loading' | 'unavailable'; document: null }
  | { status: 'ready'; document: ClimateScheduleDocument };

export function useClimateSchedules(active: boolean) {
  const [state, setState] = useState<ClimateSchedulesState>({
    status: active ? 'loading' : 'unavailable',
    document: null,
  });

  useEffect(() => {
    if (!active) {
      setState({ status: 'unavailable', document: null });
      return;
    }
    let cancelled = false;
    let unsubscribe: (() => void) | undefined;
    setState({ status: 'loading', document: null });
    subscribeClimateSchedules((document) => {
      if (!cancelled) setState({ status: 'ready', document });
    })
      .then((stop) => {
        if (cancelled) stop();
        else unsubscribe = stop;
      })
      .catch(() => {
        if (!cancelled) setState({ status: 'unavailable', document: null });
      });
    return () => {
      cancelled = true;
      unsubscribe?.();
    };
  }, [active]);

  const replaceDocument = useCallback((document: ClimateScheduleDocument) => {
    setState((current) =>
      current.status === 'ready' && current.document.revision > document.revision
        ? current
        : { status: 'ready', document }
    );
  }, []);

  return { ...state, replaceDocument };
}
