import type { Channel, ScheduleEvent } from '../src/types';

export function fetchAllSchedules(
  channels?: Record<string, Channel>,
  options?: { maxBytes?: number; linkChannels?: boolean }
): Promise<{
  events: ScheduleEvent[];
  feedResults: { league: string; status: string; count: number; error?: string }[];
}>;

export function linkEventsToChannels(
  events: ScheduleEvent[],
  channels: Record<string, Channel>
): ScheduleEvent[];

export function mergeSyncedSchedule(
  existingSchedule: ScheduleEvent[],
  freshAutoEvents: ScheduleEvent[],
  channels: Record<string, Channel>
): ScheduleEvent[];
