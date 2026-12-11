import { beforeEach, describe, expect, it, vi } from "vitest";

const loadSlots = vi.fn();
const insertEvent = vi.fn();
const deleteEvent = vi.fn();
const insertSingle = vi.fn();
const clearSlotsCache = vi.fn();
const sendHostBookingNotice = vi.fn();

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/server", () => ({ after: (fn: () => unknown) => fn() }));
vi.mock("@/lib/load-slots", () => ({ loadSlots }));
vi.mock("@/lib/google-calendar", () => ({ insertEvent, deleteEvent }));
vi.mock("@/lib/slots-cache", () => ({ clearSlotsCache }));
vi.mock("@/lib/email", () => ({ sendHostBookingNotice }));
vi.mock("@/lib/supabase", () => ({
  serviceClient: () => ({
    from: () => ({
      insert: () => ({ select: () => ({ single: insertSingle }) }),
    }),
  }),
}));

const START_ISO = "2026-09-01T17:00:00.000Z";

function validInput(overrides: Record<string, unknown> = {}) {
  return {
    date: "2026-09-01",
    startIso: START_ISO,
    duration: 30,
    name: "Dana Reed",
    company: "Acme",
    email: "dana@acme.test",
    conferencing: "meet",
    ...overrides,
  } as never;
}

async function load() {
  return (await import("./create-booking")).createBooking;
}

beforeEach(() => {
  vi.clearAllMocks();
  loadSlots.mockResolvedValue([{ startsAt: new Date(START_ISO) }]);
  insertEvent.mockResolvedValue({ eventId: "evt_1" });
  deleteEvent.mockResolvedValue(undefined);
  insertSingle.mockResolvedValue({ data: { id: "booking_1" }, error: null });
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("createBooking meetingLink validation", () => {
  const otherInput = (meetingLink: string) =>
    validInput({ conferencing: "other", meetingLink });

  it.each([
    "javascript:alert(1)",
    "data:text/html,<script>alert(1)</script>",
    "http://example.com/room",
    "ftp://example.com/room",
    "not a url",
  ])("rejects %s", async (link) => {
    const createBooking = await load();
    const result = await createBooking(otherInput(link));
    expect(result).toMatchObject({ ok: false, error: "validation" });
    expect(insertEvent).not.toHaveBeenCalled();
  });

  it("rejects links longer than 500 characters", async () => {
    const createBooking = await load();
    const link = `https://example.com/${"a".repeat(500)}`;
    const result = await createBooking(otherInput(link));
    expect(result).toMatchObject({ ok: false, error: "validation" });
  });

  it("accepts an https link", async () => {
    const createBooking = await load();
    const result = await createBooking(otherInput("https://zoom.us/j/123"));
    expect(result).toEqual({ ok: true, bookingId: "booking_1" });
    expect(insertEvent).toHaveBeenCalledWith(
      expect.objectContaining({ meeting_link: "https://zoom.us/j/123" }),
    );
  });
});

describe("createBooking availability", () => {
  it("returns slot_taken when the fresh check no longer lists the slot", async () => {
    loadSlots.mockResolvedValue([]);
    const createBooking = await load();
    const result = await createBooking(validInput());
    expect(result).toMatchObject({ ok: false, error: "slot_taken" });
    expect(insertEvent).not.toHaveBeenCalled();
  });

  it("checks availability without the slot cache", async () => {
    const createBooking = await load();
    await createBooking(validInput());
    expect(loadSlots).toHaveBeenCalledWith("2026-09-01", 30);
  });
});

describe("createBooking insert failure", () => {
  it("deletes the Google event and returns slot_taken on an overlap violation", async () => {
    insertSingle.mockResolvedValue({
      data: null,
      error: { code: "23P01", message: "conflicting key value" },
    });
    const createBooking = await load();
    const result = await createBooking(validInput());
    expect(result).toMatchObject({ ok: false, error: "slot_taken" });
    expect(deleteEvent).toHaveBeenCalledWith("evt_1");
    expect(clearSlotsCache).toHaveBeenCalled();
    expect(sendHostBookingNotice).not.toHaveBeenCalled();
  });

  it("deletes the Google event and returns unknown on another insert error", async () => {
    insertSingle.mockResolvedValue({
      data: null,
      error: { code: "XX000", message: "boom" },
    });
    const createBooking = await load();
    const result = await createBooking(validInput());
    expect(result).toMatchObject({ ok: false, error: "unknown" });
    expect(deleteEvent).toHaveBeenCalledWith("evt_1");
  });

  it("keeps the original error when deleting the event also fails", async () => {
    insertSingle.mockResolvedValue({
      data: null,
      error: { code: "23P01", message: "conflicting key value" },
    });
    deleteEvent.mockRejectedValue(new Error("google down"));
    const createBooking = await load();
    const result = await createBooking(validInput());
    expect(result).toMatchObject({ ok: false, error: "slot_taken" });
    expect(console.error).toHaveBeenCalledWith(
      "Failed to delete orphaned Google event",
      expect.any(Error),
    );
  });

  it("does not delete the event on success", async () => {
    const createBooking = await load();
    const result = await createBooking(validInput());
    expect(result).toEqual({ ok: true, bookingId: "booking_1" });
    expect(deleteEvent).not.toHaveBeenCalled();
  });
});
