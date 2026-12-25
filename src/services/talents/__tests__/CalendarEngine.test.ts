import {CalendarEngine, localIsoWithOffset} from '../CalendarEngine';
import type {CalendarAccess, CalendarItem} from '../calendarAccess';

describe('CalendarEngine', () => {
  let engine: CalendarEngine;
  let access: jest.Mocked<CalendarAccess>;

  const makeEvent = (overrides: Partial<CalendarItem> = {}): CalendarItem => ({
    id: '123',
    calendarId: '1',
    calendarName: 'Personal',
    title: 'Test Appointment',
    start: '2026-12-19T15:00:00-07:00',
    end: '2026-12-19T18:00:00-07:00',
    location: 'Calgary',
    allDay: false,
    availability: 'busy',
    ...overrides,
  });

  beforeEach(() => {
    access = {
      getEvents: jest.fn().mockResolvedValue([]),
      searchEvents: jest.fn().mockResolvedValue({items: [], truncated: false}),
      listCalendars: jest.fn().mockResolvedValue([]),
      getEventById: jest.fn().mockResolvedValue({
        id: '123',
        calendarId: '1',
        title: 'Test Appointment',
        start: '2026-12-19T22:00:00Z',
        end: '2026-12-20T01:00:00Z',
        recurring: false,
      }),
      openEventEditor: jest.fn().mockResolvedValue(undefined),
      openExistingEvent: jest.fn().mockResolvedValue(undefined),
    };

    engine = new CalendarEngine(access);
  });

  describe('Talent registration', () => {
    it('has the correct name', () => {
      expect(engine.name).toBe('calendar');
    });

    it('provides a valid tool definition', () => {
      const definition = engine.toToolDefinition();

      expect(definition.type).toBe('function');
      expect(definition.function.name).toBe('calendar');
    });

    it('supports expected operations', () => {
      const parameters = engine.toToolDefinition().function.parameters;

      expect(parameters.properties.operation.enum).toEqual([
        'get_events',
        'day_summary',
        'find_free_time',
        'create_event',
        'search_events',
        'update_event',
        'delete_event',
        'list_calendars',
      ]);
      expect(parameters.required).toEqual(['operation']);
    });
  });

  describe('Reading events', () => {
    it('normalizes a flipped offset sign to local wall time', async () => {
      const spy = jest
        .spyOn(Date.prototype, 'getTimezoneOffset')
        .mockReturnValue(420); // device UTC-07:00
      const flipped = '+06:00';
      await engine.execute({
        operation: 'get_events',
        start: `2026-12-22T00:00:00${flipped}`,
        end: `2026-12-22T23:59:59${flipped}`,
      });
      expect(access.getEvents).toHaveBeenCalledWith(
        Date.UTC(2026, 11, 22, 7, 0, 0),
        Date.UTC(2026, 11, 23, 6, 59, 59),
      );
      spy.mockRestore();
    });

    it('retrieves calendar events', async () => {
      access.getEvents.mockResolvedValue([makeEvent()]);

      const result = await engine.execute({
        operation: 'get_events',
        start: '2026-12-19T00:00:00-07:00',
        end: '2026-12-20T00:00:00-07:00',
      });

      expect(result.type).toBe('text');
      expect(result.summary).toContain('Test Appointment');
      expect(result.summary).toContain('Calgary');

      expect(access.getEvents).toHaveBeenCalledTimes(1);
    });

    it('presents event times as local ISO with offset, not UTC', async () => {
      // Native layer returns UTC Instant strings.
      access.getEvents.mockResolvedValue([
        makeEvent({
          start: '2026-12-20T04:00:00Z',
          end: '2026-12-20T05:00:00Z',
        }),
      ]);

      const result = await engine.execute({
        operation: 'get_events',
        start: '2026-12-19T00:00:00-07:00',
        end: '2026-12-20T00:00:00-07:00',
      });

      const line = result.summary.split('\n')[1];
      const parsed = JSON.parse(line);
      // Same instants, expressed with a numeric local offset instead of Z.
      expect(parsed.start).toMatch(/[+-]\d{2}:\d{2}$/);
      expect(parsed.end).toMatch(/[+-]\d{2}:\d{2}$/);
      expect(Date.parse(parsed.start)).toBe(Date.parse('2026-12-20T04:00:00Z'));
      expect(Date.parse(parsed.end)).toBe(Date.parse('2026-12-20T05:00:00Z'));
      expect(parsed.start).toBe(
        localIsoWithOffset(new Date('2026-12-20T04:00:00Z')),
      );
    });

    it('handles an empty calendar', async () => {
      const result = await engine.execute({
        operation: 'get_events',
        start: '2026-12-19T00:00:00-07:00',
        end: '2026-12-20T00:00:00-07:00',
      });

      expect(result.type).toBe('text');
      expect(result.summary).toContain('0 calendar');
    });
  });

  describe('Appointment creation', () => {
    it('opens the Android calendar editor', async () => {
      const result = await engine.execute({
        operation: 'create_event',
        title: 'Podcast Recording',
        start: '2026-12-19T15:00:00-07:00',
        end: '2026-12-19T18:00:00-07:00',
        location: 'Calgary',
      });

      expect(result.type).toBe('text');

      expect(access.openEventEditor).toHaveBeenCalledTimes(1);
      // Conflict detection reads the proposed window first.
      expect(access.getEvents).toHaveBeenCalledTimes(1);
    });

    it('preserves the requested local time', async () => {
      await engine.execute({
        operation: 'create_event',
        title: 'Three Hour Appointment',
        start: '2026-12-19T15:00:00-07:00',
        end: '2026-12-19T18:00:00-07:00',
      });

      const [title, start, end] = access.openEventEditor.mock.calls[0];

      expect(title).toBe('Three Hour Appointment');

      expect(new Date(start).toISOString()).toBe('2026-12-19T22:00:00.000Z');

      expect(new Date(end).toISOString()).toBe('2026-12-20T01:00:00.000Z');

      expect((end - start) / 3600000).toBe(3);
    });

    it('does not claim the event was saved', async () => {
      const result = await engine.execute({
        operation: 'create_event',
        title: 'Test Appointment',
        start: '2026-12-19T15:00:00-07:00',
        end: '2026-12-19T18:00:00-07:00',
      });

      expect(result.summary).toContain('NOT');
      expect(result.summary).toContain('saved');
    });

    it('rejects an empty event title', async () => {
      const result = await engine.execute({
        operation: 'create_event',
        title: '',
        start: '2026-12-19T15:00:00-07:00',
        end: '2026-12-19T18:00:00-07:00',
      });

      expect(result.type).toBe('error');

      expect(access.openEventEditor).not.toHaveBeenCalled();
    });
  });

  describe('Date validation', () => {
    it('rejects timestamps without timezone information', async () => {
      const result = await engine.execute({
        operation: 'get_events',
        start: '2026-12-19T15:00:00',
        end: '2026-12-19T18:00:00',
      });

      expect(result.type).toBe('error');
    });

    it('rejects an end time before the start', async () => {
      const result = await engine.execute({
        operation: 'create_event',
        title: 'Invalid Appointment',
        start: '2026-12-19T18:00:00-07:00',
        end: '2026-12-19T15:00:00-07:00',
      });

      expect(result.type).toBe('error');

      expect(access.openEventEditor).not.toHaveBeenCalled();
    });

    it('rejects get_events ranges longer than 90 days', async () => {
      const result = await engine.execute({
        operation: 'get_events',
        start: '2026-12-01T00:00:00Z',
        end: '2027-04-01T00:00:00Z',
      });

      expect(result.type).toBe('error');
    });
  });

  describe('Free time calculations', () => {
    it('rejects invalid durations', async () => {
      const result = await engine.execute({
        operation: 'find_free_time',
        start: '2026-12-19T00:00:00-07:00',
        end: '2026-12-20T00:00:00-07:00',
        durationMinutes: -30,
      });

      expect(result.type).toBe('error');
    });

    it('returns possible availability when no events exist', async () => {
      const result = await engine.execute({
        operation: 'find_free_time',
        start: '2026-12-19T00:00:00-07:00',
        end: '2026-12-20T00:00:00-07:00',
        durationMinutes: 60,
      });

      expect(result.type).toBe('text');

      expect(result.summary).toContain('Free blocks of at least 60 minutes');
    });
  });

  describe('System prompt timezone context', () => {
    it('injects current local datetime with numeric offset to copy', () => {
      const fragment = engine.systemPromptFragment({
        now: new Date('2026-12-17T20:45:00-07:00'),
        maxToolTurns: 4,
        activeTalents: new Set(['calendar']),
      });
      expect(fragment).toContain('current local date and time is');
      expect(fragment).toMatch(
        /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}[+-]\d{2}:\d{2}/,
      );
      expect(fragment).toMatch(
        /copy the offset shown above \([+-]\d{2}:\d{2}\)/,
      );
    });

    it('formats local ISO with the device offset for that date', () => {
      const formatted = localIsoWithOffset(new Date('2026-12-20T04:00:00Z'));
      expect(formatted).toMatch(
        /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}[+-]\d{2}:\d{2}$/,
      );
      expect(Date.parse(formatted)).toBe(Date.parse('2026-12-20T04:00:00Z'));
    });
  });

  describe('Phase 1: search / update / delete / list', () => {
    const searchArgs = {
      operation: 'search_events',
      query: 'dentist',
      start: '2026-12-19T00:00:00-07:00',
      end: '2027-02-19T00:00:00-07:00',
    };

    it('search returns IDs, instanceStart, recurring, truncation note', async () => {
      access.searchEvents.mockResolvedValue({
        items: [makeEvent({recurring: true})],
        truncated: true,
      });
      const result = await engine.execute(searchArgs);
      expect(result.type).toBe('text');
      const parsed = JSON.parse(result.summary.split('\n')[1]);
      expect(parsed.eventId).toBe('123');
      expect(parsed.instanceStart).toMatch(/[+-]\d{2}:\d{2}$/);
      expect(parsed.recurring).toBe(true);
      expect(result.summary).toContain('More results exist');
    });

    it('search rejects ranges over 90 days and empty query', async () => {
      expect(
        (
          await engine.execute({
            ...searchArgs,
            end: '2027-06-01T00:00:00-07:00',
          })
        ).type,
      ).toBe('error');
      expect((await engine.execute({...searchArgs, query: ' '})).type).toBe(
        'error',
      );
    });

    it('list_calendars needs no start/end', async () => {
      access.listCalendars.mockResolvedValue([
        {
          id: '1',
          name: 'Personal',
          visible: true,
          primary: true,
          accessLevel: 700,
          accountType: 'com.google',
        },
      ]);
      const result = await engine.execute({operation: 'list_calendars'});
      expect(result.type).toBe('text');
      expect(result.summary).toContain('Personal');
      expect(result.summary).toContain('com.google');
      expect(result.summary).not.toContain('@');
    });

    it('update opens editor in edit mode and does not claim updated', async () => {
      const result = await engine.execute({
        operation: 'update_event',
        eventId: '123',
        instanceStart: '2026-12-19T15:00:00-07:00',
        expectedTitle: 'Test Appointment',
        start: '2026-12-19T16:00:00-07:00',
        end: '2026-12-19T19:00:00-07:00',
      });
      expect(result.type).toBe('text');
      expect(access.openExistingEvent).toHaveBeenCalledWith(
        expect.objectContaining({eventId: '123', mode: 'edit'}),
      );
      expect(result.summary).toContain('NOT changed');
      expect(result.summary).toContain('Requested new time:');
      expect(result.summary).toContain('change the time manually');
    });

    it('update double-check mismatch does not open editor', async () => {
      const result = await engine.execute({
        operation: 'update_event',
        eventId: '123',
        instanceStart: '2026-12-19T15:00:00-07:00',
        expectedTitle: 'Something Else',
        title: 'New Title',
      });
      expect(result.type).toBe('error');
      expect(result.summary).toContain('search_events again');
      expect(access.openExistingEvent).not.toHaveBeenCalled();
    });

    it('update rejects invented/non-numeric eventId and no-change', async () => {
      expect(
        (
          await engine.execute({
            operation: 'update_event',
            eventId: 'abc',
            instanceStart: '2026-12-19T15:00:00-07:00',
            title: 'X',
          })
        ).type,
      ).toBe('error');
      expect(
        (
          await engine.execute({
            operation: 'update_event',
            eventId: '123',
            instanceStart: '2026-12-19T15:00:00-07:00',
          })
        ).type,
      ).toBe('error');
    });

    it('delete requires expectedTitle, opens viewer, does not claim deleted', async () => {
      expect(
        (
          await engine.execute({
            operation: 'delete_event',
            eventId: '123',
            instanceStart: '2026-12-19T15:00:00-07:00',
          })
        ).type,
      ).toBe('error');
      const result = await engine.execute({
        operation: 'delete_event',
        eventId: '123',
        instanceStart: '2026-12-19T15:00:00-07:00',
        expectedTitle: 'Test Appointment',
      });
      expect(result.type).toBe('text');
      expect(access.openExistingEvent).toHaveBeenCalledWith(
        expect.objectContaining({mode: 'view'}),
      );
      expect(result.summary).toContain('NOT deleted');
    });

    it('delete accepts title as expectedTitle alias, still double-checks', async () => {
      const ok = await engine.execute({
        operation: 'delete_event',
        eventId: '123',
        instanceStart: '2026-12-19T15:00:00-07:00',
        title: 'Test Appointment',
      });
      expect(ok.type).toBe('text');
      expect(access.openExistingEvent).toHaveBeenCalledWith(
        expect.objectContaining({mode: 'view'}),
      );
      access.openExistingEvent.mockClear();
      const mismatch = await engine.execute({
        operation: 'delete_event',
        eventId: '123',
        instanceStart: '2026-12-19T15:00:00-07:00',
        title: 'Something Else',
      });
      expect(mismatch.type).toBe('error');
      expect(access.openExistingEvent).not.toHaveBeenCalled();
    });

    it('delete accepts offset-less and date-only instanceStart as local', async () => {
      const offsetLess = await engine.execute({
        operation: 'delete_event',
        eventId: '123',
        instanceStart: '2026-12-19T15:00:00',
        expectedTitle: 'Test Appointment',
      });
      expect(offsetLess.type).toBe('text');
      expect(access.openExistingEvent).toHaveBeenCalledWith(
        expect.objectContaining({
          instanceStart: new Date(2026, 11, 19, 15, 0, 0).getTime(),
        }),
      );
      const dateOnly = await engine.execute({
        operation: 'delete_event',
        eventId: 123,
        instanceStart: '2026-12-19',
        title: 'Test Appointment',
      });
      expect(dateOnly.type).toBe('text');
      expect(access.openExistingEvent).toHaveBeenCalledWith(
        expect.objectContaining({
          eventId: '123',
          instanceStart: new Date(2026, 11, 19, 0, 0, 0).getTime(),
        }),
      );
    });

    it('delete without instanceStart uses non-recurring event start', async () => {
      const result = await engine.execute({
        operation: 'delete_event',
        eventId: '123',
        expectedTitle: 'Test Appointment',
      });
      expect(result.type).toBe('text');
      expect(access.openExistingEvent).toHaveBeenCalledWith(
        expect.objectContaining({
          instanceStart: Date.parse('2026-12-19T22:00:00Z'),
        }),
      );
      access.getEventById.mockResolvedValue({
        id: '123',
        calendarId: '1',
        title: 'Test Appointment',
        start: '2026-12-19T22:00:00Z',
        end: '2026-12-20T01:00:00Z',
        recurring: true,
      });
      const recurring = await engine.execute({
        operation: 'delete_event',
        eventId: '123',
        expectedTitle: 'Test Appointment',
      });
      expect(recurring.type).toBe('error');
      expect(recurring.summary).toContain('recurring');
    });

    it('update title echo is alias, differing title is a rename', async () => {
      const echo = await engine.execute({
        operation: 'update_event',
        eventId: '123',
        instanceStart: '2026-12-19T15:00:00',
        title: 'Test Appointment',
        start: '2026-12-19T17:00:00-07:00',
        end: '2026-12-19T18:00:00-07:00',
      });
      expect(echo.type).toBe('text');
      const rename = await engine.execute({
        operation: 'update_event',
        eventId: '123',
        instanceStart: '2026-12-19T15:00:00-07:00',
        title: 'Renamed Appointment',
      });
      expect(rename.type).toBe('text');
      expect(access.openExistingEvent).toHaveBeenCalledWith(
        expect.objectContaining({mode: 'edit', title: 'Renamed Appointment'}),
      );
    });

    it('error summary says nothing happened, never claim success', async () => {
      const result = await engine.execute({
        operation: 'delete_event',
        eventId: '123',
        instanceStart: '2026-12-19T15:00:00-07:00',
      });
      expect(result.type).toBe('error');
      expect(result.summary).toContain('FAILED');
      expect(result.summary).toContain('Nothing was created');
      expect(result.summary).toContain('expectedTitle');
    });

    it('stale ID gives search-again error, no editor', async () => {
      access.getEventById.mockResolvedValue(null);
      const result = await engine.execute({
        operation: 'delete_event',
        eventId: '999',
        instanceStart: '2026-12-19T15:00:00-07:00',
        expectedTitle: 'Gone',
      });
      expect(result.type).toBe('error');
      expect(result.summary).toContain('search_events again');
      expect(access.openExistingEvent).not.toHaveBeenCalled();
    });

    it('create with conflict opens editor and warns, no confirm round-trip', async () => {
      access.getEvents.mockResolvedValue([makeEvent()]);
      const result = await engine.execute({
        operation: 'create_event',
        title: 'Overlap test',
        start: '2026-12-19T16:30:00-07:00',
        end: '2026-12-19T17:30:00-07:00',
      });
      expect(result.type).toBe('text');
      expect(access.openEventEditor).toHaveBeenCalledTimes(1);
      expect(result.summary).toContain('Opened the Android calendar editor');
      expect(result.summary).toContain('WARNING');
      expect(result.summary).toContain('scheduling conflict');
      expect(result.summary).toContain('Test Appointment');
      expect(result.summary).toContain('Do NOT ask for confirmation');
      expect(result.summary).not.toContain('confirmConflict');
    });

    it('create without conflict opens editor with no warning', async () => {
      const result = await engine.execute({
        operation: 'create_event',
        title: 'Clear slot',
        start: '2026-12-19T16:30:00-07:00',
        end: '2026-12-19T17:30:00-07:00',
      });
      expect(result.type).toBe('text');
      expect(access.openEventEditor).toHaveBeenCalledTimes(1);
      expect(result.summary).not.toContain('WARNING');
    });

    it('confirmConflict arg is accepted harmlessly', async () => {
      access.getEvents.mockResolvedValue([makeEvent()]);
      const result = await engine.execute({
        operation: 'create_event',
        title: 'Overlap test',
        start: '2026-12-19T16:30:00-07:00',
        end: '2026-12-19T17:30:00-07:00',
        confirmConflict: true,
      });
      expect(result.type).toBe('text');
      expect(access.openEventEditor).toHaveBeenCalledTimes(1);
      expect(result.summary).toContain('WARNING');
    });

    it('update into a conflict opens editor and warns', async () => {
      access.getEvents.mockResolvedValue([
        makeEvent({id: '456', title: 'Dinner'}),
      ]);
      const result = await engine.execute({
        operation: 'update_event',
        eventId: '123',
        instanceStart: '2026-12-19T15:00:00-07:00',
        expectedTitle: 'Test Appointment',
        start: '2026-12-19T16:30:00-07:00',
        end: '2026-12-19T17:30:00-07:00',
      });
      expect(result.type).toBe('text');
      expect(access.openExistingEvent).toHaveBeenCalledTimes(1);
      expect(result.summary).toContain('WARNING');
      expect(result.summary).toContain('Dinner');
      expect(result.summary).toContain('Do NOT ask for confirmation');
    });

    it('find_free_time accepts offset-less and date-only bounds as local', async () => {
      const result = await engine.execute({
        operation: 'find_free_time',
        start: '2026-12-20T09:00:00',
        end: '2026-12-27',
        durationMinutes: 120,
      });
      expect(result.type).toBe('text');
      expect(result.summary).toContain('Free blocks of at least 120 minutes');
      const [start, end] = access.getEvents.mock.calls[0];
      expect(start).toBe(new Date(2026, 11, 20, 9, 0, 0).getTime());
      expect(end).toBe(new Date(2026, 11, 27, 0, 0, 0).getTime());
    });

    it('find_free_time with only offset-less start derives end', async () => {
      const result = await engine.execute({
        operation: 'find_free_time',
        start: '2026-12-20',
        durationMinutes: 60,
      });
      expect(result.type).toBe('text');
      const [start, end] = access.getEvents.mock.calls[0];
      expect(start).toBe(new Date(2026, 11, 20, 0, 0, 0).getTime());
      expect(end - start).toBe(7 * 86_400_000);
    });

    it('create passes description through', async () => {
      await engine.execute({
        operation: 'create_event',
        title: 'Dentist',
        start: '2026-12-19T15:00:00-07:00',
        end: '2026-12-19T16:00:00-07:00',
        description: 'Bring insurance card',
      });
      expect(access.openEventEditor.mock.calls[0][4]).toBe(
        'Bring insurance card',
      );
    });

    it('free time is a per-day summary and allows 30 days', async () => {
      const result = await engine.execute({
        operation: 'find_free_time',
        start: '2026-12-19T00:00:00-07:00',
        end: '2027-01-15T00:00:00-07:00',
        durationMinutes: 120,
        includeWeekends: false,
      });
      expect(result.type).toBe('text');
      expect(result.summary).toContain('Free blocks of at least 120 minutes');
      expect(result.summary).toContain('weekdays only');
      expect(result.summary).toMatch(/\d{4}-\d{2}-\d{2}: 09:00-17:00 free/);
    });

    it('prompt contains search-first and never-invent-ID rules', () => {
      const fragment = engine.systemPromptFragment({
        now: new Date('2026-12-17T20:45:00-07:00'),
        maxToolTurns: 4,
        activeTalents: new Set(['calendar']),
      });
      expect(fragment).toContain('FIRST call search_events');
      expect(fragment).toContain('Never invent an eventId');
      expect(fragment).toContain('60 for one hour, 120 for two hours');
      expect(fragment).toContain(
        'delete_event requires ALL of eventId, instanceStart, and expectedTitle',
      );
      expect(fragment).toContain('"operation":"update_event"');
      expect(fragment).toContain(
        'never search for or act on the conflicting event',
      );
    });
  });

  describe('Error handling', () => {
    it('handles calendar access failures', async () => {
      access.getEvents.mockRejectedValue(
        new Error('Calendar permission denied'),
      );

      const result = await engine.execute({
        operation: 'get_events',
        start: '2026-12-19T00:00:00-07:00',
        end: '2026-12-20T00:00:00-07:00',
      });

      expect(result.type).toBe('error');

      expect(result.summary).toContain('Calendar permission denied');
    });

    it('rejects unsupported operations', async () => {
      const result = await engine.execute({
        operation: 'delete_everything',
        start: '2026-12-19T00:00:00Z',
        end: '2026-12-20T00:00:00Z',
      });

      expect(result.type).toBe('error');
    });
  });

  describe('Steering and defaults (small-model robustness)', () => {
    const ctx = {
      signal: new AbortController().signal,
      now: new Date('2026-12-17T23:08:00-07:00'),
    };

    it('get_events with no dates defaults to today + tomorrow', async () => {
      const result = await engine.execute({operation: 'get_events'}, ctx);
      expect(result.type).toBe('text');
      const [start, end] = access.getEvents.mock.calls[0];
      const today = new Date(ctx.now);
      today.setHours(0, 0, 0, 0);
      const expectedEnd = new Date(today);
      expectedEnd.setDate(expectedEnd.getDate() + 2);
      expect(start).toBe(today.getTime());
      expect(end).toBe(expectedEnd.getTime());
    });

    it('get_events with only start derives end', async () => {
      await engine.execute(
        {operation: 'get_events', start: '2026-12-19T00:00:00-07:00'},
        ctx,
      );
      const [start, end] = access.getEvents.mock.calls[0];
      expect(end - start).toBe(2 * 86_400_000);
    });

    it('find_free_time defaults duration 60 and next 7 days', async () => {
      const result = await engine.execute({operation: 'find_free_time'}, ctx);
      expect(result.type).toBe('text');
      expect(result.summary).toContain('Free blocks of at least 60 minutes');
      const [start, end] = access.getEvents.mock.calls[0];
      expect(start).toBe(ctx.now.getTime());
      expect(end - start).toBe(7 * 86_400_000);
    });

    it('search_events with no dates defaults to next 90 days', async () => {
      const result = await engine.execute(
        {operation: 'search_events', query: 'dentist'},
        ctx,
      );
      expect(result.type).toBe('text');
      const [, start, end] = access.searchEvents.mock.calls[0];
      expect(start).toBe(ctx.now.getTime());
      expect(end - start).toBe(90 * 86_400_000);
    });

    it('malformed present dates still rejected with instructive error', async () => {
      const result = await engine.execute(
        {operation: 'get_events', start: 'tomorrow'},
        ctx,
      );
      expect(result.type).toBe('error');
      expect(result.summary).toContain('get_events');
      expect(result.summary).toContain('list_calendars');
    });

    it('get_events accepts a range wider than 14 days (Dec 22 case)', async () => {
      const result = await engine.execute(
        {
          operation: 'get_events',
          start: '2026-12-18T00:00:00-07:00',
          end: '2027-01-18T00:00:00-07:00',
        },
        ctx,
      );
      expect(result.type).toBe('text');
      expect(access.getEvents).toHaveBeenCalled();
    });

    it('create_event with no end defaults to one hour', async () => {
      const result = await engine.execute(
        {
          operation: 'create_event',
          title: 'Dinner at 6',
          start: '2026-12-21T18:00:00-07:00',
        },
        ctx,
      );
      expect(result.type).toBe('text');
      const [, start, end] = access.openEventEditor.mock.calls[0];
      expect(end - start).toBe(3_600_000);
      expect(result.summary).toContain('NOT been confirmed or saved');
    });

    it('invalid duration error teaches the default', async () => {
      const result = await engine.execute(
        {operation: 'find_free_time', durationMinutes: -30},
        ctx,
      );
      expect(result.type).toBe('error');
      expect(result.summary).toContain('omit it to default to 60');
    });

    it('prompt maps phrases to operations and forbids asking for date', () => {
      const fragment = engine.systemPromptFragment({
        now: ctx.now,
        maxToolTurns: 4,
        activeTalents: new Set(['calendar']),
      });
      expect(fragment).toContain('"list my calendars"');
      expect(fragment).toContain('list_calendars (no dates needed)');
      expect(fragment).toContain("what's on tomorrow");
      expect(fragment).toContain('NEVER ask the user for the current date');
      expect(fragment).toContain('NEVER say an event was created');
      expect(fragment).toContain('Do not narrate your plan');
      expect(fragment).toContain('needs ONLY a title and a date/time');
      expect(fragment).toContain('Location and description are OPTIONAL');
      expect(fragment).toContain('NEVER ask for them');
      expect(fragment).toContain('ask only for the title');
      expect(fragment).toContain('NEVER invent a title');
      expect(fragment).toContain('NEVER copy a title');
      expect(fragment).toContain('placeholders to replace');
      expect(fragment).toContain('"title":"<title the user gave>"');
      expect(fragment).toContain('"allDay":true');
      // No copyable example values: small models treat them as defaults.
      expect(fragment).not.toContain('Visiting family');
      expect(fragment).not.toContain('Test event');
      expect(fragment).not.toContain('123 Main St');
      expect(fragment).not.toContain('"eventId":"192"');
    });

    it('create_event rejects a literal placeholder title', async () => {
      const result = await engine.execute(
        {
          operation: 'create_event',
          title: '<title the user gave>',
          start: '2026-12-25',
          allDay: true,
        },
        ctx,
      );
      expect(result.type).toBe('error');
      expect(result.summary).toContain('ask the user only for the title');
      expect(result.summary).toContain('Never invent a title');
      expect(access.openEventEditor).not.toHaveBeenCalled();
    });

    it('create_event strips placeholder location/description', async () => {
      const result = await engine.execute(
        {
          operation: 'create_event',
          title: 'Real title',
          start: '2026-12-24T09:00:00-06:00',
          location: '<place the user mentioned>',
          description: '<details the user gave>',
        },
        ctx,
      );
      expect(result.type).toBe('text');
      const call = access.openEventEditor.mock.calls[0];
      expect(call[0]).toBe('Real title');
      expect(call[3]).toBe('');
      expect(call[4]).toBe('');
    });

    it('tool description enumerates operations with defaults', () => {
      const description = engine.toToolDefinition().function.description;
      expect(description).toContain('list_calendars = list calendars');
      expect(description).toContain('omit dates = today+tomorrow');
      expect(description).toContain('day_summary');
    });

    it('create_event passes location/description and where/notes aliases', async () => {
      await engine.execute(
        {
          operation: 'create_event',
          title: 'Dentist',
          start: '2026-12-24T09:00:00-06:00',
          where: '123 Main St',
          notes: 'Bring insurance card',
        },
        ctx,
      );
      const call = access.openEventEditor.mock.calls[0];
      expect(call[3]).toBe('123 Main St');
      expect(call[4]).toBe('Bring insurance card');
      expect(call[5]).toBe(false);
    });

    it('date-only start creates a single all-day event at UTC midnight', async () => {
      const result = await engine.execute(
        {
          operation: 'create_event',
          title: 'Christmas Day',
          start: '2026-12-25',
        },
        ctx,
      );
      expect(result.type).toBe('text');
      expect(result.summary).toContain('All-day event on 2026-12-25');
      const call = access.openEventEditor.mock.calls[0];
      expect(call[1]).toBe(Date.UTC(2026, 11, 25));
      expect(call[2]).toBe(Date.UTC(2026, 11, 26));
      expect(call[5]).toBe(true);
    });

    it('all-day multi-day end date is inclusive', async () => {
      const result = await engine.execute(
        {
          operation: 'create_event',
          title: 'Trip',
          start: '2026-12-25',
          end: '2026-12-27',
          allDay: true,
        },
        ctx,
      );
      expect(result.summary).toContain('2026-12-25 to 2026-12-27 inclusive');
      const call = access.openEventEditor.mock.calls[0];
      expect(call[2]).toBe(Date.UTC(2026, 11, 28));
    });

    it('allDay with a datetime uses its local date', async () => {
      await engine.execute(
        {
          operation: 'create_event',
          title: 'Holiday',
          start: '2026-12-25T10:00:00',
          all_day: 'true',
        },
        ctx,
      );
      const call = access.openEventEditor.mock.calls[0];
      expect(call[1]).toBe(Date.UTC(2026, 11, 25));
      expect(call[5]).toBe(true);
    });

    it('invalid all-day date is rejected without opening the editor', async () => {
      const result = await engine.execute(
        {operation: 'create_event', title: 'Nope', start: '2026-02-30'},
        ctx,
      );
      expect(result.type).toBe('error');
      expect(access.openEventEditor).not.toHaveBeenCalled();
    });

    it('day_summary defaults to tomorrow and reports an empty day', async () => {
      const result = await engine.execute({operation: 'day_summary'}, ctx);
      expect(result.type).toBe('text');
      const tomorrow = new Date(ctx.now);
      tomorrow.setDate(tomorrow.getDate() + 1);
      const label = `${tomorrow.getFullYear()}-${String(tomorrow.getMonth() + 1).padStart(2, '0')}-${String(tomorrow.getDate()).padStart(2, '0')}`;
      expect(result.summary).toContain(`Day summary for ${label}`);
      expect(result.summary).toContain('nothing scheduled');
    });

    it('day_summary orders events, puts all-day first, and shows gaps', async () => {
      const at = (h: number, m = 0) =>
        new Date(2026, 11, 20, h, m).toISOString();
      access.getEvents.mockResolvedValue([
        makeEvent({
          id: '2',
          title: 'Lunch',
          start: at(12),
          end: at(13),
          location: 'Cafe',
        }),
        makeEvent({
          id: '1',
          title: 'Standup',
          start: at(9),
          end: at(9, 30),
          location: '',
        }),
        makeEvent({
          id: '3',
          title: 'Birthday',
          start: new Date(Date.UTC(2026, 11, 20)).toISOString(),
          end: new Date(Date.UTC(2026, 11, 21)).toISOString(),
          allDay: true,
          location: '',
        }),
      ]);
      const result = await engine.execute(
        {operation: 'agenda', date: '2026-12-20'},
        ctx,
      );
      expect(result.type).toBe('text');
      const lines = result.summary.split('\n').slice(1);
      expect(lines[0]).toContain('All day: Birthday');
      expect(lines[1]).toContain('09:00-09:30 Standup');
      expect(lines[2]).toContain('Gap 09:30-12:00 (2h 30m free)');
      expect(lines[3]).toContain('12:00-13:00 Lunch');
      expect(lines[3]).toContain('@ Cafe');
    });
    describe('natural date tolerance', () => {
      const dec24 = {
        signal: new AbortController().signal,
        now: new Date('2026-12-24T22:44:00-06:00'),
      };

      it('all-day "Jan 1" from Dec 24 resolves to next year', async () => {
        const result = await engine.execute(
          {operation: 'create_event', title: 'New Year', start: 'Jan 1'},
          dec24,
        );
        expect(result.type).toBe('text');
        expect(result.summary).toContain('All-day event on 2027-01-01');
        const call = access.openEventEditor.mock.calls[0];
        expect(call[1]).toBe(Date.UTC(2027, 0, 1));
        expect(call[2]).toBe(Date.UTC(2027, 0, 2));
        expect(call[5]).toBe(true);
      });

      it('all-day "Dec 25" from Dec 24 stays this year', async () => {
        const result = await engine.execute(
          {
            operation: 'create_event',
            title: 'Christmas',
            start: 'December 25',
            allDay: true,
          },
          dec24,
        );
        expect(result.summary).toContain('All-day event on 2026-12-25');
        expect(access.openEventEditor.mock.calls[0][1]).toBe(
          Date.UTC(2026, 11, 25),
        );
      });

      it('accepts day-first, ordinal, explicit-year and numeric dates', async () => {
        for (const [start, expected] of [
          ['1 Jan', Date.UTC(2027, 0, 1)],
          ['January 1st, 2027', Date.UTC(2027, 0, 1)],
          ['1/1', Date.UTC(2027, 0, 1)],
          ['12/25/2026', Date.UTC(2026, 11, 25)],
        ] as const) {
          access.openEventEditor.mockClear();
          const result = await engine.execute(
            {operation: 'create_event', title: 'Dated', start},
            dec24,
          );
          expect(result.type).toBe('text');
          expect(access.openEventEditor.mock.calls[0][1]).toBe(expected);
        }
      });

      it('timed natural date with a time creates a timed event', async () => {
        const result = await engine.execute(
          {
            operation: 'create_event',
            title: 'Brunch',
            start: 'Jan 1 at 11:30 a.m.',
          },
          dec24,
        );
        expect(result.type).toBe('text');
        const call = access.openEventEditor.mock.calls[0];
        expect(call[1]).toBe(new Date(2027, 0, 1, 11, 30).getTime());
        expect(call[2] - call[1]).toBe(3_600_000);
        expect(call[5]).toBe(false);
      });

      it('day_summary and find_free_time accept natural dates', async () => {
        const summary = await engine.execute(
          {operation: 'day_summary', date: 'Jan 1'},
          dec24,
        );
        expect(summary.summary).toContain('Day summary for 2027-01-01');
        access.getEvents.mockClear();
        const free = await engine.execute(
          {operation: 'find_free_time', start: 'Dec 28', end: 'Dec 30'},
          dec24,
        );
        expect(free.type).toBe('text');
        const [start, end] = access.getEvents.mock.calls[0];
        expect(start).toBe(new Date(2026, 11, 28).getTime());
        expect(end).toBe(new Date(2026, 11, 30).getTime());
      });

      it('impossible natural dates are rejected instructively', async () => {
        for (const start of ['Feb 30', 'Smarch 1', 'Jan 32', '13/1']) {
          const result = await engine.execute(
            {operation: 'create_event', title: 'Nope', start},
            dec24,
          );
          expect(result.type).toBe('error');
          expect(result.summary).toContain('<Month> <day>');
        }
        expect(access.openEventEditor).not.toHaveBeenCalled();
      });

      it('prompt tells the model to convert named dates, not omit start', () => {
        const fragment = engine.systemPromptFragment({
          now: dec24.now,
          maxToolTurns: 4,
          activeTalents: new Set(['calendar']),
        });
        expect(fragment).toContain('already passed this year');
        expect(fragment).toContain('Never omit start');
        expect(fragment).not.toContain('Visiting family');
      });
    });
  });
});
