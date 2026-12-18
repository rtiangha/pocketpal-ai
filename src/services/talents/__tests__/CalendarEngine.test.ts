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
      openEventEditor: jest.fn().mockResolvedValue(undefined),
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
        'find_free_time',
        'create_event',
      ]);
    });
  });

  describe('Reading events', () => {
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

      expect(access.getEvents).not.toHaveBeenCalled();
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

    it('rejects date ranges longer than 14 days', async () => {
      const result = await engine.execute({
        operation: 'get_events',
        start: '2026-12-01T00:00:00Z',
        end: '2026-12-20T00:00:00Z',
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

      expect(result.summary).toContain('potential free time');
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
});
