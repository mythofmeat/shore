export interface TickInputs {
  readonly compactionEnabled: boolean;
  readonly compactionTriggered: boolean;
  readonly deepArchiveDone: boolean;
  readonly idleSecs: number;
  readonly archiveAfterSecs: number;
}

export interface TickDecision {
  readonly deepArchive: boolean;
}

export function tickDecision(i: TickInputs): TickDecision {
  return {
    deepArchive:
      i.compactionEnabled &&
      i.archiveAfterSecs > 0 &&
      !i.compactionTriggered &&
      !i.deepArchiveDone &&
      i.idleSecs >= i.archiveAfterSecs,
  };
}

export interface DayWindow {
  readonly startMinute: number;
  readonly endMinute: number;
}

export function inDayWindow(window: DayWindow, minute: number): boolean {
  return window.startMinute < window.endMinute
    ? minute >= window.startMinute && minute < window.endMinute
    : minute >= window.startMinute || minute < window.endMinute;
}
