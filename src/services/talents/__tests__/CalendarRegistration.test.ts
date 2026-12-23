import {
  registerDefaultTalents,
  resetRegisteredFlag,
  talentRegistry,
  deriveToolSchemas,
} from '../index';

describe('Calendar Talent registration', () => {
  beforeEach(() => {
    talentRegistry.reset();
    resetRegisteredFlag();
  });

  it('registers the Calendar Talent', () => {
    registerDefaultTalents();

    expect(talentRegistry.has('calendar')).toBe(true);
  });

  it('exposes the Calendar tool schema', () => {
    const schemas = deriveToolSchemas(['calendar']);

    expect(schemas).toHaveLength(1);

    expect(schemas[0].function.name).toBe('calendar');
  });

  it('exposes supported calendar operations', () => {
    const schemas = deriveToolSchemas(['calendar']);

    const parameters = schemas[0].function.parameters;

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
  });

  it('does not expose Calendar when not selected', () => {
    const schemas = deriveToolSchemas(['calculate', 'datetime']);

    const names = schemas.map(schema => schema.function.name);

    expect(names).not.toContain('calendar');
  });

  it('returns the registered Calendar engine', () => {
    registerDefaultTalents();

    const engine = talentRegistry.get('calendar');

    expect(engine).toBeDefined();
    expect(engine?.name).toBe('calendar');

    expect(typeof engine?.execute).toBe('function');
  });
});
