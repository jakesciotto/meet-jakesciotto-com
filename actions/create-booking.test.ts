import { beforeEach, describe, expect, it, vi } from "vitest";

const getSlots = vi.fn();
const insertEvent = vi.fn();
const insertSingle = vi.fn();
const clearSlotsCache = vi.fn();
const sendHostBookingNotice = vi.fn();

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/server", () => ({ after: (fn: () => unknown) => fn() }));
vi.mock("./get-slots", () => ({ getSlots }));
vi.mock("@/lib/google-calendar", () => ({ insertEvent }));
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
  getSlots.mockResolvedValue([{ startsAt: new Date(START_ISO) }]);
  insertEvent.mockResolvedValue({ eventId: "evt_1" });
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
