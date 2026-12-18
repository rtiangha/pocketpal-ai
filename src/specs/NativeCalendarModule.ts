import type {TurboModule} from 'react-native';
import {TurboModuleRegistry} from 'react-native';

/** Android-only. JSON transport deliberately avoids Codegen object-array type ambiguity. */
export interface Spec extends TurboModule {
  getEvents(startMillis: number, endMillis: number): Promise<string>;
  /** Opens the system calendar editor. true means launched, NOT saved. */
  openEventEditor(
    title: string,
    startTime: string,
    endTime: string,
    location: string,
    timezone: string,
  ): Promise<boolean>;
}

export default TurboModuleRegistry.get<Spec>('NativeCalendarModule');
