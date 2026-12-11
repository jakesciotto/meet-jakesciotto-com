"use server";

import { revalidatePath } from "next/cache";
import { after } from "next/server";
import { z } from "zod";
import { serviceClient } from "@/lib/supabase";
import { deleteEvent, insertEvent } from "@/lib/google-calendar";
import { sendHostBookingNotice } from "@/lib/email";
import { MEETING_DURATIONS } from "@/lib/durations";
import { loadSlots } from "@/lib/load-slots";
import { clearSlotsCache } from "@/lib/slots-cache";

const MEETING_LINK_MAX_LENGTH = 500;

function isHttpsUrl(value: string): boolean {
  try {
    return new URL(value).protocol === "https:";
  } catch {
    return false;
  }
}

const InputSchema = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  startIso: z.string().datetime(),
  duration: z.literal([...MEETING_DURATIONS]),
  name: z.string().trim().min(1).max(100),
  company: z.string().trim().min(1).max(120),
  email: z.string().trim().toLowerCase().email().max(200),
  conferencing: z.enum(["meet", "phone", "other"]),
  phone: z.string().trim().max(40).optional(),
  meetingLink: z
    .string()
    .trim()
    .max(MEETING_LINK_MAX_LENGTH)
    .refine(isHttpsUrl, { message: "Meeting link must be an https URL." })
    .optional(),
  notes: z.string().trim().max(1000).optional(),
});

const EXCLUSION_VIOLATION = "23P01";

export type CreateBookingInput = z.infer<typeof InputSchema>;

export type CreateBookingResult =
  | { ok: true; bookingId: string }
  | {
      ok: false;
      error: "slot_taken" | "validation" | "unknown";
      message: string;
    };

export async function createBooking(
  rawInput: CreateBookingInput,
): Promise<CreateBookingResult> {
  const parsed = InputSchema.safeParse(rawInput);
  if (!parsed.success) {
    return { ok: false, error: "validation", message: parsed.error.message };
  }
  const input = parsed.data;

  if (input.conferencing === "phone" && !input.phone) {
    return {
      ok: false,
      error: "validation",
      message: "Phone number is required for phone calls.",
    };
  }
  if (input.conferencing === "other" && !input.meetingLink) {
    return {
      ok: false,
      error: "validation",
      message: "Please paste your meeting link.",
    };
  }

  const slots = await loadSlots(input.date, input.duration);
  const startMs = new Date(input.startIso).getTime();
  const stillFree = slots.some((s) => s.startsAt.getTime() === startMs);
  if (!stillFree) {
    clearSlotsCache();
    return {
      ok: false,
      error: "slot_taken",
      message: "That time was just taken. Pick another.",
    };
  }

  const startsAt = new Date(input.startIso);
  const endsAt = new Date(startsAt.getTime() + input.duration * 60 * 1000);

  const description = [
    `Booking via meet.jakesciotto.com`,
    `Company: ${input.company}`,
    input.notes ? `\nNotes:\n${input.notes}` : null,
  ]
    .filter(Boolean)
    .join("\n");

  let event: Awaited<ReturnType<typeof insertEvent>>;
  try {
    event = await insertEvent({
      summary: `Meeting with ${input.name} (${input.company})`,
      description,
      startsAt,
      endsAt,
      attendeeEmail: input.email,
      attendeeName: input.name,
      conferencing: input.conferencing,
      invitee_phone: input.phone,
      meeting_link: input.meetingLink,
    });
  } catch (e) {
    console.error("Failed to insert Google Calendar event", e);
    return {
      ok: false,
      error: "unknown",
      message:
        "We couldn't create the calendar event. Try again, or pick another time.",
    };
  }

  const supabase = serviceClient();
  const { data: inserted, error: insertError } = await supabase
    .from("bookings")
    .insert({
      google_event_id: event.eventId,
      invitee_name: input.name,
      invitee_company: input.company,
      invitee_email: input.email,
      invitee_phone: input.phone ?? null,
      meeting_link: input.meetingLink ?? null,
      conferencing: input.conferencing,
      starts_at: startsAt.toISOString(),
      ends_at: endsAt.toISOString(),
    })
    .select("id")
    .single();

  if (insertError || !inserted) {
    try {
      await deleteEvent(event.eventId);
    } catch (e) {
      console.error("Failed to delete orphaned Google event", e);
    }

    if (insertError?.code === EXCLUSION_VIOLATION) {
      clearSlotsCache();
      return {
        ok: false,
        error: "slot_taken",
        message: "That time was just taken. Pick another.",
      };
    }

    console.error("Failed to write booking row", insertError);
    return {
      ok: false,
      error: "unknown",
      message:
        "We couldn't save your booking. Try again, or pick another time.",
    };
  }

  after(() =>
    sendHostBookingNotice({
      bookingId: inserted.id,
      inviteeName: input.name,
      inviteeCompany: input.company,
      inviteeEmail: input.email,
      startsAt,
      endsAt,
      conferencing: input.conferencing,
      inviteePhone: input.phone,
      meetingLink: input.meetingLink,
      notes: input.notes,
    }),
  );

  clearSlotsCache();
  revalidatePath("/");

  return { ok: true, bookingId: inserted.id };
}
