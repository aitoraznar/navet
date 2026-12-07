import type {
  ClimateSchedule,
  ClimateScheduleEntry,
  ClimateSchedulePeriod,
} from '@navet/app/services/climate-schedule.service';
import type { TemperatureUnit } from '@navet/app/utils/temperature';
import { convertCelsiusPresetToSourceUnit } from './climate-temperature-presets';

export type ClimateScheduleProblem = 'noDays' | 'endBeforeStart' | 'overlap';

const WEEKDAYS: ClimateSchedulePeriod['days'] = ['mon', 'tue', 'wed', 'thu', 'fri'];

function presetInSourceUnit(celsius: number, unit: TemperatureUnit | undefined) {
  const value = convertCelsiusPresetToSourceUnit(celsius, unit);
  return unit === 'fahrenheit' ? Math.round(value) : value;
}

export function createDefaultClimateSchedulePeriod(
  unit: TemperatureUnit | undefined
): ClimateSchedulePeriod {
  return {
    days: [...WEEKDAYS],
    start: '07:00',
    end: '22:00',
    temperature: presetInSourceUnit(21, unit),
  };
}

export function defaultClimateScheduleOutsideTemperature(unit: TemperatureUnit | undefined) {
  return presetInSourceUnit(17, unit);
}

export function createDefaultClimateSchedule(unit: TemperatureUnit | undefined): ClimateSchedule {
  return {
    enabled: true,
    periods: [createDefaultClimateSchedulePeriod(unit)],
    outside: { action: 'temperature', temperature: defaultClimateScheduleOutsideTemperature(unit) },
  };
}

export function toClimateScheduleDraft(entry: ClimateScheduleEntry): ClimateSchedule {
  return {
    enabled: entry.enabled,
    periods: entry.periods.map((period) => ({ ...period, days: [...period.days] })),
    outside: { ...entry.outside },
  };
}

export function toPeriodEndInput(end: string) {
  return end === '24:00' ? '00:00' : end;
}

export function fromPeriodEndInput(value: string) {
  return value === '00:00' ? '24:00' : value;
}

function toMinutes(value: string) {
  const match = /^(\d{2}):(\d{2})$/.exec(value);
  if (!match) return Number.NaN;
  return Number(match[1]) * 60 + Number(match[2]);
}

export function findClimateScheduleProblem(
  schedule: ClimateSchedule
): ClimateScheduleProblem | null {
  const busy = new Map<string, Array<[number, number]>>();
  for (const period of schedule.periods) {
    if (period.days.length === 0) return 'noDays';
    const start = toMinutes(period.start);
    const end = toMinutes(period.end);
    if (!(start < end)) return 'endBeforeStart';
    for (const day of period.days) {
      const ranges = busy.get(day) ?? [];
      if (ranges.some(([otherStart, otherEnd]) => start < otherEnd && otherStart < end)) {
        return 'overlap';
      }
      ranges.push([start, end]);
      busy.set(day, ranges);
    }
  }
  return null;
}
