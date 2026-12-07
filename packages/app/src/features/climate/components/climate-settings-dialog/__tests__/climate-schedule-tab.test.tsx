import type { ClimateScheduleDocument } from '@navet/app/services/climate-schedule.service';
import { homeAssistantService } from '@navet/app/services/home-assistant.service';
import { useSettingsStore } from '@navet/app/stores/settings-store';
import { renderWithProviders } from '@navet/app/test/render';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import type { Connection } from 'home-assistant-js-websocket';
import { toast } from 'sonner';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ClimateSettingsDialog } from '../index';
import type { ClimateSettingsDialogProps } from '../types';

vi.mock('sonner', () => ({
  toast: { success: vi.fn(), warning: vi.fn(), error: vi.fn() },
}));

vi.mock('@navet/app/commands', () => ({
  dispatchEntityCommand: vi.fn().mockResolvedValue({ accepted: true }),
}));

function scheduleDocument(
  overrides: Partial<ClimateScheduleDocument> = {}
): ClimateScheduleDocument {
  return {
    schemaVersion: 1,
    revision: 4,
    timeZone: 'Europe/Madrid',
    schedules: {},
    ...overrides,
  };
}

function installConnection(options: {
  subscribe?: () => Promise<ClimateScheduleDocument>;
  send?: (message: Record<string, unknown>) => Promise<unknown>;
}) {
  const subscribeMessage = vi.fn(async (callback: (value: unknown) => void) => {
    callback(await (options.subscribe ?? (async () => scheduleDocument()))());
    return () => undefined;
  });
  const sendMessagePromise = vi.fn(options.send ?? (async () => scheduleDocument()));
  vi.spyOn(homeAssistantService, 'getConnection').mockReturnValue({
    subscribeMessage,
    sendMessagePromise,
  } as unknown as Connection);
  return { subscribeMessage, sendMessagePromise };
}

function renderDialog(overrides: Partial<ClimateSettingsDialogProps> = {}) {
  renderWithProviders(
    <ClimateSettingsDialog
      entityId="climate.hallway"
      providerId="home_assistant"
      isOpen
      onOpenChange={vi.fn()}
      name="Hallway"
      isOn
      mode="heat"
      targetTemp={21}
      currentTemp={20}
      sourceTemperatureUnit="celsius"
      minTemp={7}
      maxTemp={30}
      step={0.5}
      supportedClimateModes={['heat', 'off']}
      onModeChange={vi.fn()}
      onTargetTempChange={vi.fn()}
      {...overrides}
    />
  );
}

function openSectionMenu() {
  fireEvent.keyDown(screen.getAllByRole('button', { name: 'More actions' })[0] as HTMLElement, {
    key: 'Enter',
  });
}

async function openScheduleTab() {
  openSectionMenu();
  fireEvent.click(await screen.findByRole('menuitem', { name: /^Schedule$/ }));
}

function scheduleSectionShown() {
  openSectionMenu();
  return {
    controls: screen.queryByRole('menuitem', { name: /^Controls$/ }) !== null,
    schedule: screen.queryByRole('menuitem', { name: /^Schedule$/ }) !== null,
  };
}

describe('ClimateSettingsDialog schedule tab', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.restoreAllMocks();
    useSettingsStore.setState({ temperatureUnit: 'celsius' });
  });

  it('given no Navet integration with schedules, when the dialog opens, then there is no Schedule section', async () => {
    const { subscribeMessage } = installConnection({
      subscribe: () => Promise.reject({ code: 'unknown_command', message: 'Unknown command.' }),
    });

    renderDialog();
    await waitFor(() => expect(subscribeMessage).toHaveBeenCalled());
    await act(async () => undefined);

    expect(scheduleSectionShown()).toEqual({ controls: true, schedule: false });
  });

  it('given a Homey thermostat, when the dialog opens, then there is no Schedule section', async () => {
    installConnection({});

    renderDialog({ entityId: 'homey:climate.hallway', providerId: 'homey' });
    await act(async () => undefined);

    expect(scheduleSectionShown()).toEqual({ controls: true, schedule: false });
  });

  it('given a thermostat without a schedule, when a Saturday period is added and saved, then it is sent with the base revision', async () => {
    const { sendMessagePromise } = installConnection({});
    renderDialog();
    await openScheduleTab();

    fireEvent.click(screen.getByRole('button', { name: 'Add period' }));
    fireEvent.click(
      within(screen.getByRole('group', { name: 'Period 2 · Days' })).getByRole('button', {
        name: 'Saturday',
      })
    );
    fireEvent.click(screen.getByRole('button', { name: 'Save schedule' }));

    await waitFor(() =>
      expect(sendMessagePromise).toHaveBeenCalledWith({
        type: 'navet/climate_schedules/set',
        entityId: 'climate.hallway',
        baseRevision: 4,
        schedule: {
          enabled: true,
          periods: [
            {
              days: ['mon', 'tue', 'wed', 'thu', 'fri'],
              start: '07:00',
              end: '22:00',
              temperature: 21,
            },
            { days: ['sat'], start: '07:00', end: '22:00', temperature: 21 },
          ],
          outside: { action: 'temperature', temperature: 17 },
        },
      })
    );
  });

  it('given another device saved first, when the schedule is saved, then the latest schedule is reloaded and a warning is shown', async () => {
    const latest = scheduleDocument({
      revision: 5,
      schedules: {
        'climate.hallway': {
          entityId: 'climate.hallway',
          enabled: true,
          periods: [{ days: ['sat', 'sun'], start: '09:00', end: '23:00', temperature: 20 }],
          outside: { action: 'off' },
          nextChange: null,
          lastError: null,
        },
      },
    });
    installConnection({
      send: async (message) => {
        if (message.type === 'navet/climate_schedules/set') {
          throw { code: 'stale_revision', message: 'The schedules changed elsewhere.' };
        }
        return latest;
      },
    });
    renderDialog();
    await openScheduleTab();

    fireEvent.click(screen.getByRole('button', { name: 'Save schedule' }));

    await waitFor(() =>
      expect({
        start: screen.getByLabelText<HTMLInputElement>('Period 1 · From').value,
        warning: vi.mocked(toast.warning).mock.calls[0]?.[0],
      }).toEqual({
        start: '09:00',
        warning: 'This schedule changed on another device. Review it and save again.',
      })
    );
  });
});
