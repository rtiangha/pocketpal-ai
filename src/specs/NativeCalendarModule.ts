import type {TurboModule} from 'react-native';
import {TurboModuleRegistry} from 'react-native';

/** Android-only. JSON transport deliberately avoids Codegen object-array type ambiguity. */
export interface Spec extends TurboModule {
  getEvents(startMillis: number, endMillis: number): Promise<string>;
  /** JSON object: {truncated: boolean, events: [...]}. */
  searchEvents(
    query: string,
    startMillis: number,
    endMillis: number,
  ): Promise<string>;
  listCalendars(): Promise<string>;
  /** JSON object for the event, or '' if it no longer exists. */
  getEventById(eventId: string): Promise<string>;
  /** Opens the system calendar editor. true means launched, NOT saved. */
  openEventEditor(
    title: string,
    startMillis: number,
    endMillis: number,
    location: string,
    description: string,
    allDay: boolean,
  ): Promise<boolean>;
  /**
   * Opens an existing event in the editor ('edit') or viewer ('view').
   * true means launched, NOT updated or deleted. Empty title/location and
   * zero start/end mean no prefill for that field.
   */
  openExistingEvent(
    eventId: string,
    instanceStartMillis: number,
    mode: string,
    title: string,
    startMillis: number,
    endMillis: number,
    location: string,
  ): Promise<boolean>;
}

export default TurboModuleRegistry.get<Spec>('NativeCalendarModule');
