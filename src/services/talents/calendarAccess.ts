import {PermissionsAndroid, Platform} from 'react-native';
import NativeCalendarModule from '../../specs/NativeCalendarModule';

export interface CalendarItem {
  id: string;
  calendarId: string;
  calendarName: string;
  title: string;
  start: string;
  end: string;
  location: string;
  allDay: boolean;
  recurring?: boolean;
  availability: 'busy' | 'free' | 'tentative';
}

export interface CalendarInfo {
  id: string;
  name: string;
  visible: boolean;
  primary: boolean;
  accessLevel: number;
  accountType: string;
}

export interface ExistingEvent {
  id: string;
  calendarId: string;
  title: string;
  start: string;
  end: string;
  recurring: boolean;
}

export interface OpenExistingEventOptions {
  eventId: string;
  instanceStart: number;
  mode: 'edit' | 'view';
  title: string;
  start: number;
  end: number;
  location: string;
}

export interface CalendarAccess {
  getEvents(start: number, end: number): Promise<CalendarItem[]>;
  searchEvents(
    query: string,
    start: number,
    end: number,
  ): Promise<{items: CalendarItem[]; truncated: boolean}>;
  listCalendars(): Promise<CalendarInfo[]>;
  getEventById(eventId: string): Promise<ExistingEvent | null>;
  openEventEditor(
    title: string,
    start: number,
    end: number,
    location: string,
    description: string,
    allDay: boolean,
  ): Promise<void>;
  openExistingEvent(options: OpenExistingEventOptions): Promise<void>;
}

export function createCalendarAccess(): CalendarAccess {
  const module = () => {
    if (Platform.OS !== 'android' || !NativeCalendarModule) {
      throw new Error('Calendar Talent requires the Android native module');
    }
    return NativeCalendarModule;
  };
  const requireReadPermission = async () => {
    const granted = await PermissionsAndroid.request(
      PermissionsAndroid.PERMISSIONS.READ_CALENDAR,
    );
    if (granted !== PermissionsAndroid.RESULTS.GRANTED) {
      throw new Error('Calendar reading permission was not granted');
    }
  };
  const parseArray = <T>(json: string): T[] => {
    const parsed: unknown = JSON.parse(json);
    if (!Array.isArray(parsed)) {
      throw new Error('Calendar module returned an invalid result');
    }
    return parsed as T[];
  };
  return {
    async getEvents(start, end) {
      await requireReadPermission();
      return parseArray<CalendarItem>(await module().getEvents(start, end));
    },
    async searchEvents(query, start, end) {
      await requireReadPermission();
      const parsed: unknown = JSON.parse(
        await module().searchEvents(query, start, end),
      );
      if (
        !parsed ||
        typeof parsed !== 'object' ||
        !Array.isArray((parsed as {events?: unknown}).events)
      ) {
        throw new Error('Calendar module returned an invalid result');
      }
      const result = parsed as {events: CalendarItem[]; truncated?: unknown};
      return {items: result.events, truncated: result.truncated === true};
    },
    async listCalendars() {
      await requireReadPermission();
      return parseArray<CalendarInfo>(await module().listCalendars());
    },
    async getEventById(eventId) {
      await requireReadPermission();
      const json = await module().getEventById(eventId);
      if (!json) {
        return null;
      }
      return JSON.parse(json) as ExistingEvent;
    },
    async openEventEditor(title, start, end, location, description, allDay) {
      const launched = await module().openEventEditor(
        title,
        start,
        end,
        location,
        description,
        allDay,
      );
      if (!launched) {
        throw new Error('No compatible calendar editor was available');
      }
    },
    async openExistingEvent(options) {
      const launched = await module().openExistingEvent(
        options.eventId,
        options.instanceStart,
        options.mode,
        options.title,
        options.start,
        options.end,
        options.location,
      );
      if (!launched) {
        throw new Error('No compatible calendar editor was available');
      }
    },
  };
}
