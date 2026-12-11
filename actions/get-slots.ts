"use server";

import { assertSlotRequest, loadSlots } from "@/lib/load-slots";
import { getCachedSlots, setCachedSlots } from "@/lib/slots-cache";
import type { Slot } from "@/lib/slots";
import type { MeetingDuration } from "@/lib/durations";

export async function getSlots(date: string, duration: MeetingDuration): Promise<Slot[]> {
  assertSlotRequest(date, duration);

  const cacheKey = `${date}:${duration}`;
  const cached = getCachedSlots(cacheKey);
  if (cached) return cached;

  const slots = await loadSlots(date, duration);
  setCachedSlots(cacheKey, slots);
  return slots;
}
