from __future__ import annotations

import asyncio

from homeos.backend.src.domains.home_mode.engine import HomeModeTriggersState, cancel_home_mode_holds


async def test_cancel_home_mode_holds_cancels_timers_and_fired_tasks() -> None:
    state = HomeModeTriggersState()
    loop = asyncio.get_running_loop()
    fired: list[str] = []

    timer = loop.call_later(60, fired.append, "timer")
    state.hold_timers["demo:state:binary_sensor.door"] = timer

    async def hold_task() -> None:
        await asyncio.sleep(60)
        fired.append("task")

    task = loop.create_task(hold_task())
    state.hold_tasks.add(task)
    task.add_done_callback(state.hold_tasks.discard)

    cancelled = cancel_home_mode_holds(state)
    assert cancelled == [task]
    assert timer.cancelled()
    assert not state.hold_timers
    assert not state.hold_tasks

    await asyncio.gather(*cancelled, return_exceptions=True)
    await asyncio.sleep(0)
    assert task.cancelled()
    assert fired == []


async def test_cancel_home_mode_holds_can_keep_already_fired_tasks() -> None:
    state = HomeModeTriggersState()
    loop = asyncio.get_running_loop()
    timer = loop.call_later(60, lambda: None)
    state.hold_timers["demo:state:binary_sensor.door"] = timer

    async def hold_task() -> None:
        await asyncio.sleep(0.01)

    task = loop.create_task(hold_task())
    state.hold_tasks.add(task)
    task.add_done_callback(state.hold_tasks.discard)

    assert cancel_home_mode_holds(state, cancel_tasks=False) == []
    assert timer.cancelled()
    assert not state.hold_timers
    assert task in state.hold_tasks

    await task
    assert task.done()
    assert not state.hold_tasks
