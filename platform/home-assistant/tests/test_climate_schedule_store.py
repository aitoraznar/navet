from __future__ import annotations

import copy
import importlib.util
import pathlib
import sys
import types
import unittest
from datetime import datetime, timedelta, timezone
from unittest.mock import patch

ENTITY_ID = "climate.living_room"
MONDAY = datetime(2026, 11, 30, tzinfo=timezone.utc)


def _install_host_fakes() -> None:
    voluptuous = types.ModuleType("voluptuous")
    voluptuous.Required = lambda value: value
    voluptuous.ALLOW_EXTRA = object()

    class _Schema:
        def extend(self, _value, **_kwargs):
            return self

    websocket_api = types.ModuleType("homeassistant.components.websocket_api")
    websocket_api.ActiveConnection = object
    websocket_api.BASE_COMMAND_MESSAGE_SCHEMA = _Schema()
    websocket_api.async_register_command = lambda *_args, **_kwargs: None
    websocket_api.async_response = lambda function: function
    components = types.ModuleType("homeassistant.components")
    components.websocket_api = websocket_api
    core = types.ModuleType("homeassistant.core")
    core.HomeAssistant = object
    core.callback = lambda function: function
    event = types.ModuleType("homeassistant.helpers.event")
    event.async_track_time_interval = lambda *_args: lambda: None
    storage = types.ModuleType("homeassistant.helpers.storage")
    storage.Store = object
    dt = types.ModuleType("homeassistant.util.dt")
    dt.utcnow = lambda: datetime.now(timezone.utc)
    util = types.ModuleType("homeassistant.util")
    util.dt = dt
    package = types.ModuleType("navet")
    package.__path__ = []
    const = types.ModuleType("navet.const")
    const.DOMAIN = "navet"

    for name, module in {
        "voluptuous": voluptuous,
        "homeassistant": types.ModuleType("homeassistant"),
        "homeassistant.components": components,
        "homeassistant.components.websocket_api": websocket_api,
        "homeassistant.core": core,
        "homeassistant.helpers": types.ModuleType("homeassistant.helpers"),
        "homeassistant.helpers.event": event,
        "homeassistant.helpers.storage": storage,
        "homeassistant.util": util,
        "homeassistant.util.dt": dt,
        "navet": package,
        "navet.const": const,
    }.items():
        sys.modules.setdefault(name, module)


def _load_module():
    _install_host_fakes()
    path = (
        pathlib.Path(__file__).parents[1]
        / "custom_components"
        / "navet"
        / "climate_schedule_store.py"
    )
    spec = importlib.util.spec_from_file_location("navet.climate_schedule_store", path)
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module
    assert spec.loader is not None
    spec.loader.exec_module(module)
    return module


schedules = _load_module()


class _MemoryStore:
    def __init__(self, values: dict[str, object]):
        self.values = values

    async def async_load(self):
        return copy.deepcopy(self.values.get("data"))

    async def async_save(self, value):
        self.values["data"] = copy.deepcopy(value)


class _Services:
    def __init__(self):
        self.calls = []
        self.error: Exception | None = None

    async def async_call(self, domain, service, data, **kwargs):
        self.calls.append((domain, service, copy.deepcopy(data)))
        if self.error:
            raise self.error


class _States:
    def __init__(self):
        self.values = {ENTITY_ID: "heat"}

    def get(self, entity_id):
        value = self.values.get(entity_id)
        return types.SimpleNamespace(state=value) if value is not None else None


class _Hass:
    def __init__(self):
        self.data = {}
        self.services = _Services()
        self.states = _States()
        self.config = types.SimpleNamespace(time_zone="Europe/Madrid")


def _schedule(**overrides):
    return {
        "enabled": True,
        "periods": [
            {
                "days": ["mon", "tue", "wed", "thu", "fri"],
                "start": "07:00",
                "end": "22:00",
                "temperature": 21,
            }
        ],
        "outside": {"action": "temperature", "temperature": 17},
        **overrides,
    }


def _madrid(day: datetime, hour: int, minute: int = 0) -> datetime:
    return day.replace(hour=hour - 1, minute=minute)


class ClimateScheduleAuthorityTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.storage: dict[str, object] = {}
        self.hass = _Hass()

    async def _authority(self, now: datetime):
        with patch.object(schedules, "Store", lambda *_args, **_kwargs: _MemoryStore(self.storage)), \
                patch.object(schedules, "_now", return_value=now):
            authority = schedules.ClimateScheduleAuthority(self.hass)
            await authority.async_start()
        return authority

    async def _save(self, authority, now: datetime, schedule=None):
        with patch.object(schedules, "_now", return_value=now):
            return await authority.async_set(ENTITY_ID, schedule or _schedule(), authority.revision)

    async def _tick(self, authority, now: datetime):
        with patch.object(schedules, "_now", return_value=now):
            await authority.async_tick(now)

    async def test_given_a_weekday_period_when_it_starts_then_it_sets_the_comfort_temperature(self):
        authority = await self._authority(_madrid(MONDAY, 6))
        await self._save(authority, _madrid(MONDAY, 6))

        await self._tick(authority, _madrid(MONDAY, 7))

        self.assertEqual(
            self.hass.services.calls,
            [("climate", "set_temperature", {"entity_id": ENTITY_ID, "temperature": 21.0})],
        )

    async def test_given_a_lower_night_temperature_when_the_period_ends_then_it_sets_17(self):
        authority = await self._authority(_madrid(MONDAY, 12))
        await self._save(authority, _madrid(MONDAY, 12))

        await self._tick(authority, _madrid(MONDAY, 22))

        self.assertEqual(
            self.hass.services.calls,
            [("climate", "set_temperature", {"entity_id": ENTITY_ID, "temperature": 17.0})],
        )

    async def test_given_turn_off_outside_periods_when_the_period_ends_then_it_turns_off(self):
        authority = await self._authority(_madrid(MONDAY, 12))
        await self._save(authority, _madrid(MONDAY, 12), _schedule(outside={"action": "off"}))

        await self._tick(authority, _madrid(MONDAY, 22))

        self.assertEqual(self.hass.services.calls, [("climate", "turn_off", {"entity_id": ENTITY_ID})])

    async def test_given_the_thermostat_is_off_when_a_period_starts_then_it_turns_on_and_sets_the_temperature(self):
        self.hass.states.values[ENTITY_ID] = "off"
        authority = await self._authority(_madrid(MONDAY, 6))
        await self._save(authority, _madrid(MONDAY, 6))

        await self._tick(authority, _madrid(MONDAY, 7))

        self.assertEqual(
            self.hass.services.calls,
            [
                ("climate", "turn_on", {"entity_id": ENTITY_ID}),
                ("climate", "set_temperature", {"entity_id": ENTITY_ID, "temperature": 21.0}),
            ],
        )

    async def test_given_a_manual_change_mid_period_then_nothing_is_sent_until_the_next_change(self):
        authority = await self._authority(_madrid(MONDAY, 6))
        await self._save(authority, _madrid(MONDAY, 6))
        await self._tick(authority, _madrid(MONDAY, 7))
        self.hass.services.calls.clear()

        for hour in range(8, 22):
            await self._tick(authority, _madrid(MONDAY, hour))

        self.assertEqual(self.hass.services.calls, [])

    async def test_given_home_assistant_was_stopped_across_changes_when_it_restarts_then_the_latest_missed_change_runs_once(self):
        authority = await self._authority(_madrid(MONDAY, 6))
        await self._save(authority, _madrid(MONDAY, 6))
        await self._tick(authority, _madrid(MONDAY, 7))
        await authority.async_stop()
        self.hass.services.calls.clear()

        tuesday = MONDAY + timedelta(days=1)
        restarted = await self._authority(_madrid(tuesday, 8))
        await self._tick(restarted, _madrid(tuesday, 8, 1))

        self.assertEqual(
            self.hass.services.calls,
            [("climate", "set_temperature", {"entity_id": ENTITY_ID, "temperature": 21.0})],
        )

    async def test_given_dst_changes_then_a_skipped_time_runs_at_03_00_and_a_repeated_time_runs_once(self):
        sunday_only = _schedule(
            periods=[{"days": ["sun"], "start": "02:30", "end": "12:00", "temperature": 20}]
        )
        spring_forward = datetime(2026, 3, 29, 0, 0, tzinfo=timezone.utc)
        authority = await self._authority(spring_forward)
        await self._save(authority, spring_forward, sunday_only)
        await self._tick(authority, datetime(2026, 3, 29, 0, 59, tzinfo=timezone.utc))
        early_calls = list(self.hass.services.calls)
        await self._tick(authority, datetime(2026, 3, 29, 1, 0, tzinfo=timezone.utc))
        spring_calls = self.hass.services.calls[len(early_calls):]

        self.storage.clear()
        self.hass.services.calls.clear()
        fall_back = datetime(2026, 10, 25, 0, 0, tzinfo=timezone.utc)
        authority = await self._authority(fall_back)
        await self._save(authority, fall_back, sunday_only)
        for minute in range(0, 180):
            await self._tick(authority, fall_back + timedelta(minutes=minute))

        self.assertEqual(
            {"before 03:00": early_calls, "at 03:00": len(spring_calls), "fall back": len(self.hass.services.calls)},
            {"before 03:00": [], "at 03:00": 1, "fall back": 1},
        )

    async def test_given_the_thermostat_rejects_a_change_then_the_error_is_kept_and_the_next_change_still_runs(self):
        authority = await self._authority(_madrid(MONDAY, 6))
        await self._save(authority, _madrid(MONDAY, 6))
        self.hass.services.error = RuntimeError("Thermostat unavailable")
        await self._tick(authority, _madrid(MONDAY, 7))
        error = authority.public_document(_madrid(MONDAY, 8))["schedules"][ENTITY_ID]["lastError"]
        self.hass.services.error = None

        await self._tick(authority, _madrid(MONDAY, 22))

        self.assertEqual(
            (error["message"], self.hass.services.calls[-1]),
            (
                "Thermostat unavailable",
                ("climate", "set_temperature", {"entity_id": ENTITY_ID, "temperature": 17.0}),
            ),
        )

    async def test_given_a_disabled_schedule_when_a_change_time_passes_then_nothing_is_sent(self):
        authority = await self._authority(_madrid(MONDAY, 6))
        await self._save(authority, _madrid(MONDAY, 6), _schedule(enabled=False))

        await self._tick(authority, _madrid(MONDAY, 7))

        self.assertEqual(self.hass.services.calls, [])

    async def test_given_two_saves_from_the_same_revision_then_the_second_is_rejected(self):
        authority = await self._authority(_madrid(MONDAY, 6))
        base_revision = authority.revision
        with patch.object(schedules, "_now", return_value=_madrid(MONDAY, 6)):
            await authority.async_set(ENTITY_ID, _schedule(), base_revision)

            with self.assertRaises(schedules.ClimateScheduleConflictError):
                await authority.async_set(ENTITY_ID, _schedule(), base_revision)

    async def test_given_invalid_periods_or_temperatures_then_the_schedule_is_not_saved(self):
        invalid = {
            "overlapping": _schedule(
                periods=[
                    {"days": ["mon"], "start": "07:00", "end": "12:00", "temperature": 21},
                    {"days": ["mon"], "start": "11:00", "end": "14:00", "temperature": 20},
                ]
            ),
            "crossing midnight": _schedule(
                periods=[{"days": ["mon"], "start": "22:00", "end": "06:00", "temperature": 21}]
            ),
            "not a number": _schedule(
                periods=[{"days": ["mon"], "start": "07:00", "end": "12:00", "temperature": float("nan")}]
            ),
        }
        for name, schedule in invalid.items():
            with self.subTest(name):
                with self.assertRaises(schedules.ClimateScheduleError):
                    schedules.validate_schedule(ENTITY_ID, schedule)


if __name__ == "__main__":
    unittest.main()
