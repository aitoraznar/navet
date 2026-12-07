import { SelectableRadioList, SelectableRadioRow } from '@navet/app/components/patterns';
import { Button, Input, InteractivePill, MessageBar } from '@navet/app/components/primitives';
import { DeviceControlRow, DialogSectionRow } from '@navet/app/components/shared/device-editor';
import {
  createDefaultClimateSchedule,
  createDefaultClimateSchedulePeriod,
  defaultClimateScheduleOutsideTemperature,
  findClimateScheduleProblem,
  fromPeriodEndInput,
  toClimateScheduleDraft,
  toPeriodEndInput,
} from '@navet/app/features/climate/utils/climate-schedule-draft';
import { useI18n } from '@navet/app/hooks';
import {
  CLIMATE_SCHEDULE_DAYS,
  type ClimateSchedule,
  ClimateScheduleConflictError,
  type ClimateScheduleDay,
  type ClimateScheduleDocument,
  type ClimateSchedulePeriod,
  deleteClimateSchedule,
  loadClimateSchedules,
  saveClimateSchedule,
} from '@navet/app/services/climate-schedule.service';
import type { TemperatureUnit } from '@navet/app/utils/temperature';
import { CalendarClock } from 'lucide-react';
import { useEffect, useId, useState } from 'react';
import { toast } from 'sonner';
import { ClimateTempControls } from '../climate-card/climate-temp-controls';

const MAX_PERIODS = 28;

export interface ClimateScheduleTemperatureScale {
  min: number;
  max: number;
  step: number;
  toDisplay: (sourceValue: number) => number;
  toSource: (displayValue: number) => number;
  format: (sourceValue: number) => string;
}

interface ClimateScheduleTabProps {
  entityId: string;
  document: ClimateScheduleDocument;
  onDocumentChange: (document: ClimateScheduleDocument) => void;
  sourceTemperatureUnit: TemperatureUnit;
  scale: ClimateScheduleTemperatureScale;
  className?: string;
}

interface ScheduleEdit {
  draft: ClimateSchedule;
  revision: number;
  dirty: boolean;
}

function readEdit(
  document: ClimateScheduleDocument,
  entityId: string,
  unit: TemperatureUnit
): ScheduleEdit {
  const entry = document.schedules[entityId];
  return {
    draft: entry ? toClimateScheduleDraft(entry) : createDefaultClimateSchedule(unit),
    revision: document.revision,
    dirty: false,
  };
}

function formatChangeTime(at: string, locale: string, timeZone: string) {
  const options: Intl.DateTimeFormatOptions = {
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
  };
  try {
    return new Intl.DateTimeFormat(locale, { ...options, timeZone }).format(new Date(at));
  } catch {
    return new Intl.DateTimeFormat(locale, options).format(new Date(at));
  }
}

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

export function ClimateScheduleTab({
  entityId,
  document,
  onDocumentChange,
  sourceTemperatureUnit,
  scale,
  className,
}: ClimateScheduleTabProps) {
  const { t, locale } = useI18n();
  const outsideGroupName = useId();
  const [edit, setEdit] = useState(() => readEdit(document, entityId, sourceTemperatureUnit));
  const [busy, setBusy] = useState(false);
  const entry = document.schedules[entityId];
  const { draft } = edit;
  const problem = findClimateScheduleProblem(draft);
  const dayLabel = (day: ClimateScheduleDay, weekday: 'short' | 'long') =>
    new Intl.DateTimeFormat(locale, { weekday, timeZone: 'UTC' }).format(
      new Date(Date.UTC(2026, 0, 5 + CLIMATE_SCHEDULE_DAYS.indexOf(day)))
    );

  useEffect(() => {
    setEdit((current) =>
      current.dirty || current.revision === document.revision
        ? current
        : readEdit(document, entityId, sourceTemperatureUnit)
    );
  }, [document, entityId, sourceTemperatureUnit]);

  const update = (next: ClimateSchedule) =>
    setEdit((current) => ({ ...current, draft: next, dirty: true }));
  const updatePeriod = (index: number, changes: Partial<ClimateSchedulePeriod>) =>
    update({
      ...draft,
      periods: draft.periods.map((period, position) =>
        position === index ? { ...period, ...changes } : period
      ),
    });
  const toggleDay = (index: number, day: ClimateScheduleDay) => {
    const days = draft.periods[index]?.days ?? [];
    updatePeriod(index, {
      days: CLIMATE_SCHEDULE_DAYS.filter((value) =>
        value === day ? !days.includes(day) : days.includes(value)
      ),
    });
  };

  const run = async (request: () => Promise<ClimateScheduleDocument>, successMessage: string) => {
    setBusy(true);
    try {
      const next = await request();
      onDocumentChange(next);
      setEdit(readEdit(next, entityId, sourceTemperatureUnit));
      toast.success(successMessage);
    } catch (error) {
      if (error instanceof ClimateScheduleConflictError) {
        await loadClimateSchedules()
          .then((latest) => {
            onDocumentChange(latest);
            setEdit(readEdit(latest, entityId, sourceTemperatureUnit));
          })
          .catch(() => undefined);
        toast.warning(t('climate.schedule.changedElsewhere'));
      } else {
        toast.error(t('climate.schedule.saveFailed', { message: errorMessage(error) }));
      }
    } finally {
      setBusy(false);
    }
  };

  const nextChange = entry?.enabled ? entry.nextChange : null;
  const outsideTemperature =
    draft.outside.action === 'temperature' ? draft.outside.temperature : null;

  return (
    <div className={className}>
      <DeviceControlRow
        kind="toggle"
        theme="dark"
        label={t('climate.schedule.enabled')}
        icon={<CalendarClock className="h-4 w-4" />}
        status={
          nextChange
            ? t('climate.schedule.nextChange', {
                when: formatChangeTime(nextChange.at, locale, document.timeZone),
                value:
                  nextChange.action === 'off' || nextChange.temperature === undefined
                    ? t('common.off')
                    : scale.format(nextChange.temperature),
              })
            : undefined
        }
        checked={draft.enabled}
        disabled={busy}
        onCheckedChange={(enabled) => update({ ...draft, enabled })}
      />

      {entry?.lastError ? (
        <MessageBar tone="warning">
          {t('climate.schedule.lastError', { message: entry.lastError.message })}
        </MessageBar>
      ) : null}

      <DialogSectionRow
        label={t('climate.schedule.periods')}
        helperText={t('climate.schedule.timeZone', { timeZone: document.timeZone })}
      >
        <ul className="space-y-3">
          {draft.periods.map((period, index) => {
            const periodLabel = t('climate.schedule.period', { index: index + 1 });
            return (
              <li
                key={index}
                aria-label={periodLabel}
                className="space-y-3 rounded-2xl border border-white/10 bg-white/5 p-3"
              >
                <fieldset
                  aria-label={`${periodLabel} · ${t('climate.schedule.days')}`}
                  className="m-0 flex min-w-0 flex-wrap gap-1.5 border-0 p-0"
                >
                  {CLIMATE_SCHEDULE_DAYS.map((day) => (
                    <InteractivePill
                      key={day}
                      type="button"
                      size="compact"
                      active={period.days.includes(day)}
                      aria-pressed={period.days.includes(day)}
                      aria-label={dayLabel(day, 'long')}
                      disabled={busy}
                      onClick={() => toggleDay(index, day)}
                    >
                      {dayLabel(day, 'short')}
                    </InteractivePill>
                  ))}
                </fieldset>
                <div className="grid grid-cols-2 gap-2">
                  <Input
                    type="time"
                    aria-label={`${periodLabel} · ${t('climate.schedule.from')}`}
                    value={period.start}
                    disabled={busy}
                    onChange={(event) => updatePeriod(index, { start: event.target.value })}
                  />
                  <Input
                    type="time"
                    aria-label={`${periodLabel} · ${t('climate.schedule.to')}`}
                    value={toPeriodEndInput(period.end)}
                    disabled={busy}
                    onChange={(event) =>
                      updatePeriod(index, { end: fromPeriodEndInput(event.target.value) })
                    }
                  />
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-sm text-white/78">{t('climate.schedule.temperature')}</span>
                  <ClimateTempControls
                    targetTemp={scale.toDisplay(period.temperature)}
                    onTempChange={(value) =>
                      updatePeriod(index, { temperature: scale.toSource(value) })
                    }
                    isOn={!busy}
                    size="medium"
                    controlSize="sm"
                    minTemp={scale.min}
                    maxTemp={scale.max}
                    step={scale.step}
                    targetLabel={`${periodLabel} · ${t('climate.schedule.temperature')}`}
                  >
                    <span className="min-w-[5ch] text-center text-lg font-semibold tabular-nums text-white">
                      {scale.format(period.temperature)}
                    </span>
                  </ClimateTempControls>
                </div>
                {draft.periods.length > 1 ? (
                  <Button
                    variant="ghost"
                    size="small"
                    disabled={busy}
                    onClick={() =>
                      update({
                        ...draft,
                        periods: draft.periods.filter((_, position) => position !== index),
                      })
                    }
                  >
                    {t('climate.schedule.removePeriod')}
                  </Button>
                ) : null}
              </li>
            );
          })}
        </ul>
        {draft.periods.length < MAX_PERIODS ? (
          <Button
            className="mt-3"
            variant="secondary"
            size="small"
            disabled={busy}
            onClick={() =>
              update({
                ...draft,
                periods: [
                  ...draft.periods,
                  {
                    ...createDefaultClimateSchedulePeriod(sourceTemperatureUnit),
                    days: [],
                  },
                ],
              })
            }
          >
            {t('climate.schedule.addPeriod')}
          </Button>
        ) : null}
      </DialogSectionRow>

      <DialogSectionRow label={t('climate.schedule.outside')}>
        <SelectableRadioList theme="dark">
          {(['off', 'temperature'] as const).map((action) => (
            <li key={action}>
              <SelectableRadioRow
                size="compact"
                theme="dark"
                name={outsideGroupName}
                value={action}
                checked={draft.outside.action === action}
                disabled={busy}
                onValueChange={() =>
                  update({
                    ...draft,
                    outside:
                      action === 'off'
                        ? { action }
                        : {
                            action,
                            temperature:
                              outsideTemperature ??
                              defaultClimateScheduleOutsideTemperature(sourceTemperatureUnit),
                          },
                  })
                }
                label={t(
                  action === 'off'
                    ? 'climate.schedule.outsideOff'
                    : 'climate.schedule.outsideTemperature'
                )}
              />
            </li>
          ))}
        </SelectableRadioList>
        {outsideTemperature !== null ? (
          <div className="mt-3 flex justify-end">
            <ClimateTempControls
              targetTemp={scale.toDisplay(outsideTemperature)}
              onTempChange={(value) =>
                update({
                  ...draft,
                  outside: { action: 'temperature', temperature: scale.toSource(value) },
                })
              }
              isOn={!busy}
              size="medium"
              controlSize="sm"
              minTemp={scale.min}
              maxTemp={scale.max}
              step={scale.step}
              targetLabel={`${t('climate.schedule.outside')} · ${t('climate.schedule.temperature')}`}
            >
              <span className="min-w-[5ch] text-center text-lg font-semibold tabular-nums text-white">
                {scale.format(outsideTemperature)}
              </span>
            </ClimateTempControls>
          </div>
        ) : null}
      </DialogSectionRow>

      {problem ? (
        <MessageBar tone="error">{t(`climate.schedule.problem.${problem}`)}</MessageBar>
      ) : null}

      <div className="flex flex-wrap gap-2">
        <Button
          variant="primary"
          disabled={busy || problem !== null || (!!entry && !edit.dirty)}
          onClick={() =>
            void run(
              () => saveClimateSchedule(entityId, draft, edit.revision),
              t('climate.schedule.saved')
            )
          }
        >
          {t('climate.schedule.save')}
        </Button>
        {entry ? (
          <Button
            variant="destructive"
            disabled={busy}
            onClick={() =>
              void run(
                () => deleteClimateSchedule(entityId, edit.revision),
                t('climate.schedule.deleted')
              )
            }
          >
            {t('climate.schedule.delete')}
          </Button>
        ) : null}
      </div>
    </div>
  );
}
