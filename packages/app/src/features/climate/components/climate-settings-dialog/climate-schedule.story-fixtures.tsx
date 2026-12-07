import { Button } from '@navet/app/components/primitives/button';
import type { ClimateScheduleDocument } from '@navet/app/services/climate-schedule.service';
import { homeAssistantService } from '@navet/app/services/home-assistant.service';
import { SettingsDialogStoryFrame } from '@navet/app/storybook/story-frames';
import type { Meta, StoryObj } from '@storybook/react-vite';
import type { Connection } from 'home-assistant-js-websocket';
import { useEffect, useState } from 'react';
import { expect, within } from 'storybook/test';
import { ClimateSettingsDialog } from './index';

const ENTITY_ID = 'climate.living_room';

function scheduleDocument(withSchedule: boolean): ClimateScheduleDocument {
  return {
    schemaVersion: 1,
    revision: withSchedule ? 3 : 0,
    timeZone: 'Europe/Madrid',
    schedules: withSchedule
      ? {
          [ENTITY_ID]: {
            entityId: ENTITY_ID,
            enabled: true,
            periods: [
              {
                days: ['mon', 'tue', 'wed', 'thu', 'fri'],
                start: '07:00',
                end: '22:00',
                temperature: 21,
              },
              { days: ['sat', 'sun'], start: '09:00', end: '23:00', temperature: 21.5 },
            ],
            outside: { action: 'temperature', temperature: 17 },
            nextChange: { at: '2026-12-07T21:00:00Z', action: 'temperature', temperature: 17 },
            lastError: null,
          },
        }
      : {},
  };
}

function ClimateScheduleDialogStory({ withSchedule = true }: { withSchedule?: boolean }) {
  const [isOpen, setIsOpen] = useState(false);
  const [mode, setMode] = useState('heat');
  const [targetTemp, setTargetTemp] = useState(21);

  useEffect(() => {
    const getConnection = homeAssistantService.getConnection;
    let document = scheduleDocument(withSchedule);
    homeAssistantService.getConnection = () =>
      ({
        subscribeMessage: async (callback: (value: unknown) => void) => {
          callback(document);
          return () => undefined;
        },
        sendMessagePromise: async (message: Record<string, unknown>) => {
          if (message.type === 'navet/climate_schedules/set') {
            document = {
              ...document,
              revision: document.revision + 1,
              schedules: {
                ...document.schedules,
                [ENTITY_ID]: {
                  ...(message.schedule as ClimateScheduleDocument['schedules'][string]),
                  entityId: ENTITY_ID,
                  nextChange: null,
                  lastError: null,
                },
              },
            };
          }
          return document;
        },
      }) as unknown as Connection;
    return () => {
      homeAssistantService.getConnection = getConnection;
    };
  }, [withSchedule]);

  return (
    <SettingsDialogStoryFrame parentCardClassName="bg-[linear-gradient(180deg,rgba(249,115,22,0.22),rgba(15,23,42,0.28))]">
      <div className="relative flex items-start justify-center p-6">
        <Button variant="secondary" onClick={() => setIsOpen(true)}>
          Open Climate dialog
        </Button>
      </div>
      <ClimateSettingsDialog
        entityId={ENTITY_ID}
        providerId="home_assistant"
        isOpen={isOpen}
        onOpenChange={setIsOpen}
        name="Living Room"
        isOn
        mode={mode}
        targetTemp={targetTemp}
        currentTemp={20}
        sourceTemperatureUnit="celsius"
        minTemp={7}
        maxTemp={30}
        step={0.5}
        supportedClimateModes={['heat', 'off']}
        onTargetTempChange={setTargetTemp}
        onModeChange={setMode}
      />
    </SettingsDialogStoryFrame>
  );
}

const meta = {
  component: ClimateScheduleDialogStory,
  tags: ['!autodocs'],
  parameters: { layout: 'fullscreen' },
  args: { withSchedule: true },
} satisfies Meta<typeof ClimateScheduleDialogStory>;

export default meta;

type Story = StoryObj<typeof meta>;

async function openSchedule({ canvas, userEvent }: Parameters<NonNullable<Story['play']>>[0]) {
  await userEvent.click(canvas.getByRole('button', { name: 'Open Climate dialog' }));
  const dialog = within(await within(document.body).findByRole('dialog'));
  await userEvent.click(dialog.getByRole('button', { name: 'More actions' }));
  await userEvent.click(await within(document.body).findByRole('menuitem', { name: 'Schedule' }));
  return dialog;
}

export const Saved: Story = {
  play: async (context) => {
    const dialog = await openSchedule(context);
    await expect(dialog.getByRole('switch', { name: 'Run this schedule' })).toBeChecked();
    await expect(dialog.getByLabelText('Period 2 · From')).toHaveValue('09:00');
    await expect(dialog.getByRole('radio', { name: 'Set a temperature' })).toBeChecked();
    await expect(dialog.getByRole('button', { name: 'Save schedule' })).toBeDisabled();
  },
};

export const New: Story = {
  args: { withSchedule: false },
  play: async (context) => {
    const dialog = await openSchedule(context);
    await context.userEvent.click(dialog.getByRole('button', { name: 'Add period' }));
    await expect(dialog.getByText('Choose at least one day for each period.')).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Save schedule' })).toBeDisabled();
  },
};

export const Mobile: Story = {
  ...Saved,
  globals: { viewport: { value: 'mobile1', isRotated: false } },
};
