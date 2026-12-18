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
  availability: 'busy' | 'free' | 'tentative';
}

export interface CalendarAccess {
  getEvents(start: number, end: number): Promise<CalendarItem[]>;
  openEventEditor(
    title: string,
    start: string,
    end: string,
    location: string,
    timezone?: string,
  ): Promise<void>;
}

export function createCalendarAccess(): CalendarAccess {
  const module = () => {
    if (Platform.OS !== 'android' || !NativeCalendarModule) {
      throw new Error('Calendar Talent requires the Android native module');
    }
    return NativeCalendarModule;
  };
  return {
    async getEvents(start, end) {
      const granted = await PermissionsAndroid.request(
        PermissionsAndroid.PERMISSIONS.READ_CALENDAR,
      );
      if (granted !== PermissionsAndroid.RESULTS.GRANTED) {
        throw new Error('Calendar reading permission was not granted');
      }
      const json = await module().getEvents(start, end);
      const parsed: unknown = JSON.parse(json);
      if (!Array.isArray(parsed)) {
        throw new Error('Calendar module returned an invalid result');
      }
      return parsed as CalendarItem[];
    },
    async openEventEditor(title, start, end, location) {
      const launched = await module().openEventEditor(
        title,
        start,
        end,
        location,
        timezone,
      ) {
      const launched = await module().openEventEditor(
        title,
        start,
        end,
        location,
        timezone ?? '',
      );
      if (!launched) {
        throw new Error('No compatible calendar editor was available');
      }
    },
  };
}
