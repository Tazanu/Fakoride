/**
 * Every call this app makes, typed.
 *
 * The shapes mirror what the API actually returns — they are not a guess. If a
 * field moves, this file is where the compiler tells you, rather than a screen
 * rendering `undefined` in front of a driver on the roadside.
 */

import { api, setToken } from "./client";
import type { DriverStatus, Fare } from "./session";
import type { TripRoute } from "./rider";

// --- shared shapes ----------------------------------------------------------

export type PaymentMethod = "CASH" | "MOMO" | "ORANGE_MONEY";
export type TripStatus =
  | "REQUESTED"
  | "OFFERED"
  | "ACCEPTED"
  | "ARRIVED"
  | "IN_PROGRESS"
  | "COMPLETED"
  | "CANCELLED_BY_RIDER"
  | "CANCELLED_BY_DRIVER"
  | "NO_DRIVER_FOUND"
  /** Ended by Fako Ride itself — an operator, or the watchdog. Nothing charged. */
  | "CANCELLED_BY_OPS";

// As in rider.ts: one session module, re-exported where screens expect it.
export { auth } from "./session";
export type { Me, Driver, DriverStatus } from "./session";

// --- becoming a driver ------------------------------------------------------

export const onboarding = {
  apply: (body: {
    name: string;
    plate: string;
    cniNumber: string;
    homeZone?: string;
    /** A taxi unless he rides a moto where motos run. */
    vehicleType?: "CAR" | "MOTO";
    gender?: "UNSPECIFIED" | "WOMAN" | "MAN";
    hasSpareHelmet?: boolean;
  }) =>
    api
      .post<{ id: string; status: DriverStatus; next: string; token?: string }>("/drivers/apply", body)
      .then(async (res) => {
        // He signed in as a rider; this is the token that says he is a driver.
        // Kept before anything else is asked, or the next request is refused.
        if (res.token) await setToken(res.token);
        return res;
      }),

  updateProfile: (body: { gender?: "UNSPECIFIED" | "WOMAN" | "MAN"; hasSpareHelmet?: boolean; homeZone?: string }) =>
    api.patch<{ gender: string; hasSpareHelmet: boolean; homeZoneId: string | null }>("/drivers/me", body),
};

// --- being on the road ------------------------------------------------------

export type TodaySummary = {
  date: string;
  tripCount: number;
  earnedXaf: number;
  /** Always zero. Rendered anyway — it is the entire pitch. */
  commissionXaf: 0;
  accessFee: { amountXaf: number; paid: boolean } | null;
  keptXaf: number;
};

export type ZoneDemand = {
  zone: string;
  name: string;
  pickupPoint: string | null;
  waitingRiders: number;
  driversNearby: number;
  level: "QUIET" | "STEADY" | "BUSY";
};

export const shift = {
  /**
   * The offer he is holding right now, with the seconds actually left.
   *
   * For an app opened from a notification: the socket event that carried the
   * offer was sent while the app was asleep, and is gone.
   */
  currentOffer: () => api.get<{ offer: TripOffer | null }>("/drivers/me/offer"),

  goOnline: (lat: number, lng: number) =>
    api.post<{ online: true; zone: { code: string; name: string } }>("/drivers/online", { lat, lng }),

  goOffline: () => api.post<{ online: false }>("/drivers/offline"),

  /** The fallback. In normal operation position rides the socket instead. */
  /**
   * Where he is now. Sent every half minute while he is online (see
   * driver/presence). `online: false` means the server no longer has him
   * online, and the sender should stop.
   */
  pushPosition: (lat: number, lng: number) =>
    api.post<{ ok: true; online?: boolean }>("/drivers/position", { lat, lng }),

  today: () => api.get<TodaySummary>("/drivers/me/today"),

  demand: () => api.get<{ windowMinutes: number; zones: ZoneDemand[] }>("/demand/zones"),
};

// --- a trip -----------------------------------------------------------------

/** What arrives on the socket when a trip is offered. Twelve seconds to answer. */
export type TripOffer = {
  tripId: string;
  priceXaf: number;
  pickupLabel: string;
  /** Where at the pickup she is, if she said — "blue gate behind the church". */
  pickupNote: string | null;
  /** Who he is collecting, when it is not the person who booked. First name. */
  passengerName?: string | null;
  dropLabel: string;
  /** Stops on the way. A longer job than its two ends suggest. */
  stopCount?: number;
  /** Part of priceXaf that Fako pays him: the rider's discount. */
  fromFakoXaf?: number;
  pickupDistanceM: number;
  /** Minutes to her by road, when the server could route it. */
  pickupMinutes: number | null;
  paymentMethod: PaymentMethod;
  needsHelmet: boolean;
  expiresInSeconds: number;
};

export type TripDetail = {
  id: string;
  status: TripStatus;
  /** What the rider pays. His fare is this plus discountXaf. */
  priceXaf: number;
  /** Taken off for the rider and paid to him by Fako. */
  discountXaf?: number;
  paymentMethod: PaymentMethod;
  pickupLabel: string;
  dropLabel: string;
  from: { code: string; name: string };
  to: { code: string; name: string };
  /** Where she is waiting and where she is going — what his map draws. */
  pickup: { lat: number; lng: number };
  drop: { lat: number; lng: number };
  /** Where at the pickup she is, if she said. */
  pickupNote: string | null;
  /** A ride booked for somebody else: look for, and call, this person. */
  passenger?: { name: string; phone: string | null } | null;
  /** Stops on the way, in order. */
  stops?: { lat: number; lng: number; label: string; zone: string }[];
  /** Never present for a driver. He types what the rider reads out. */
  pin?: undefined;
  /**
   * Who he is picking up — first name only, and only while the ride is live.
   * Her number for the same window, so "Call her" calls her.
   */
  rider?: {
    firstName: string | null;
    hasPhoto: boolean;
    phone: string;
    /** Where she is now, while he is coming — null when her phone has not said lately. */
    riderPosition?: { lat: number; lng: number; accuracy: number | null; at: string } | null;
  };
  fare: Fare;
  needsHelmet: boolean;
  womanDriverOnly: boolean;
  requestedAt: string;
  acceptedAt: string | null;
  startedAt: string | null;
  completedAt: string | null;
};

export const trips = {
  get: (id: string) => api.get<TripDetail>(`/trips/${id}`),

  /** The road right now: to her pickup, then to where she is going. */
  route: (id: string) => api.get<TripRoute>(`/trips/${id}/route`),

  list: (limit = 20) => api.get<{ trips: unknown[]; nextBefore: string | null }>(`/trips?limit=${limit}`),

  accept: (id: string) =>
    api.post<{ status: "ACCEPTED"; pickupLabel: string; priceXaf: number }>(`/trips/${id}/accept`),

  /** "Leave it" — not a cancellation, because nothing was agreed yet. */
  decline: (id: string) => api.post<{ declined: true; passedOn: boolean }>(`/trips/${id}/decline`),

  arrived: (id: string) => api.post<{ status: "ARRIVED" }>(`/trips/${id}/arrived`),

  /** The PIN gate. Wrong code, no trip — and no fare dispute either. */
  start: (id: string, pin: string) => api.post<{ status: "IN_PROGRESS" }>(`/trips/${id}/start`, { pin }),

  complete: (id: string) =>
    api.post<{
      status: "COMPLETED";
      priceXaf: number;
      paymentMethod: PaymentMethod;
      payment: { id: string; status: string } | null;
    }>(`/trips/${id}/complete`),

  cancel: (id: string, reason?: string) =>
    api.post<{ status: string; requeued?: boolean }>(`/trips/${id}/cancel`, { reason }),

  /** Her phone payment failed and she paid him at the kerb. */
  paidCash: (id: string) => api.post<{ fare: Fare }>(`/trips/${id}/paid-cash`),

  sos: (id: string, body: { lat?: number; lng?: number; note?: string }) =>
    api.post<{ alertId: string; status: string; next: string; contactsTold: number }>(`/trips/${id}/sos`, body),
};

// --- documents --------------------------------------------------------------

export type DocumentKind = "NATIONAL_ID" | "VEHICLE_REGISTRATION" | "DRIVER_PHOTO";

export type DocumentState = {
  kind: DocumentKind;
  uploaded: boolean;
  uploadedAt: string | null;
  byteSize: number | null;
};

/**
 * What he has sent, and what is still missing.
 *
 * Note what is *not* here: the file, or any key to fetch it with. A driver has
 * no reason to read his own ID card back out of us, and not returning it means
 * a stolen token cannot be used to harvest identity documents.
 */
export const driverDocuments = {
  list: () =>
    api.get<{ required: DocumentKind[]; documents: DocumentState[]; complete: boolean }>(
      "/drivers/me/documents",
    ),
};

// --- money ------------------------------------------------------------------

export type EarningsDay = {
  date: string;
  weekday: string;
  earnedXaf: number;
  tripCount: number;
  feeXaf: number;
  worked: boolean;
  /** A Monday he did not work. Named, so a missing bar reads as a choice. */
  ghostTown: boolean;
};

export type WeekEarnings = {
  from: string;
  to: string;
  days: EarningsDay[];
  earnedXaf: number;
  feesXaf: number;
  keptXaf: number;
  tripCount: number;
  daysWorked: number;
  feesPaidCount: number;
  /** The same fares under a commission app's 20%, against the day fees paid here. */
  commission: { ratePercent: number; commissionXaf: number; feesXaf: number; savedXaf: number };
  /** This week's ride bonuses. Null when Fako is not running any. */
  bonus: {
    rides: number;
    tiers: { rides: number; xaf: number; earned: boolean }[];
    next: { rides: number; xaf: number; ridesToGo: number } | null;
    earnedXaf: number;
  } | null;
};

export type Balance = {
  payableXaf: number;
  heldXaf: number;
  paidOutXaf: number;
  note: string;
  unpaidFees: { date: string; amountXaf: number; lastFailure: string | null }[];
  unpaidFeesXaf: number;
  /** The part of that old enough to stop him going online. Zero: he may. */
  overdueFeesXaf: number;
};

/** What pressing "Pay now" did. PENDING: the prompt is on his phone. */
export type FeePayment = {
  status: "PENDING" | "SUCCESSFUL" | "FAILED" | "EXPIRED" | "CREATED" | "NOTHING_DUE";
  amountXaf?: number;
  remainingXaf: number;
};

export const money = {
  week: () => api.get<WeekEarnings>("/drivers/me/week"),

  earnings: (days = 7) => api.get<unknown>(`/drivers/me/earnings?days=${days}`),

  /** Only ever mobile fares. Cash was handed to him and was never ours. */
  balance: () => api.get<Balance>("/drivers/me/balance"),

  /** Put the MoMo prompt for his oldest unpaid day on his phone, now. */
  payFees: () => api.post<FeePayment>("/drivers/me/fees/pay"),

  cashOut: (amountXaf?: number) =>
    api.post<{ id: string; amountXaf: number; status: string; next: string; failureReason: string | null }>(
      "/drivers/me/cashout",
      amountXaf ? { amountXaf } : {},
    ),

  payments: () =>
    api.get<{
      payments: {
        id: string;
        purpose: string;
        status: string;
        amountXaf: number;
        createdAt: string;
        confirmedAt: string | null;
        failureReason: string | null;
      }[];
    }>("/drivers/me/payments"),
};

// --- where we are -----------------------------------------------------------

export const geo = {
  zones: () =>
    api.get<{ zones: { code: string; name: string; town: string; elevationM: number; moto?: boolean }[] }>("/geo/zones", {
      anonymous: true,
    }),

  resolve: (lat: number, lng: number) =>
    api.get<{
      zone: { code: string; name: string };
      label: string;
      nearestLandmark: { name: string; distanceKm: number } | null;
    }>(`/geo/resolve?lat=${lat}&lng=${lng}`, { anonymous: true }),

  notices: () =>
    api.get<{
      notices: { message: string; messageFr: string | null; severity: string; zone: string | null }[];
    }>("/geo/notices", { anonymous: true }),
};
