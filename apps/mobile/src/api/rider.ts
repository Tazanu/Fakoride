/**
 * Every call this app makes, typed.
 *
 * The shapes mirror what the API actually returns — they are not a guess. If a
 * field moves, this file is where the compiler tells you, rather than a screen
 * rendering `undefined` in front of somebody standing at a junction at night.
 */

import { api } from "./client";
import type { Fare } from "./session";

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

// Who is signed in lives in one place now that one app serves both sides.
// Re-exported so a screen can keep importing it from the module it already uses.
export { auth } from "./session";
export type { Me, Driver, DriverStatus } from "./session";

/**
 * Telling us something went wrong.
 *
 * The API has carried this since the beginning and no screen ever called it,
 * so the ops console has been answering a queue nothing could fill. The
 * categories are the schema's own — sending anything else is refused.
 */
export type ComplaintCategory =
  | "FARE_DISPUTE"
  | "DRIVER_CONDUCT"
  | "SAFETY"
  | "LOST_ITEM"
  | "APP_PROBLEM"
  | "OTHER";

export type MyComplaint = {
  id: string;
  tripId: string | null;
  category: ComplaintCategory;
  message: string;
  status: "OPEN" | "ANSWERED" | "CLOSED";
  createdAt: string;
  /** The day we promised an answer by. */
  respondBy: string;
  answeredAt: string | null;
  /** What a person wrote back. Null until somebody has. */
  response: string | null;
};

export const complaints = {
  file: (body: { category: ComplaintCategory; message: string; tripId?: string }) =>
    api.post<{ id: string; status: string; respondBy: string; next: string }>("/complaints", body),

  /**
   * What she told us, and what came back.
   *
   * The API has answered this from the beginning and no screen ever asked.
   * The end-of-trip form promised "a person reads this and answers you within
   * a day" — and the answer then had nowhere to land. Ops has been writing
   * replies into a void.
   */
  mine: () => api.get<{ complaints: MyComplaint[] }>("/complaints/mine"),
};

// --- where we are -----------------------------------------------------------

export type Zone = {
  code: string;
  name: string;
  town: string;
  elevationM: number;
  /** Whether moto (bendskin) rides are offered here. */
  moto?: boolean;
};

export type VehicleType = "CAR" | "MOTO";

export type Landmark = {
  name: string;
  zone: string;
  zoneName: string;
  lat: number;
  lng: number;
};

export type Resolved = {
  /** False for a point the nearest zone is still too far from — outside Fako. */
  inArea: boolean;
  zone: { code: string; name: string };
  /** "Checkpoint" or "Mile 17 Motor Park, Mile 17" — already de-duplicated. */
  label: string;
  nearestLandmark: { name: string; distanceKm: number } | null;
};

export const geo = {
  zones: () => api.get<{ zones: Zone[] }>("/geo/zones", { anonymous: true }),

  /** Turns a GPS fix into the words a person would say. */
  resolve: (lat: number, lng: number) =>
    api.get<Resolved>(`/geo/resolve?lat=${lat}&lng=${lng}`, { anonymous: true }),

  /** The road between two points, for the confirm screen's preview. */
  route: (
    from: { lat: number; lng: number },
    to: { lat: number; lng: number },
    via: { lat: number; lng: number }[] = [],
  ) =>
    api.get<RouteInfo>(
      `/geo/route?fromLat=${from.lat}&fromLng=${from.lng}&toLat=${to.lat}&toLng=${to.lng}` +
        (via.length ? `&via=${via.map((p) => `${p.lat},${p.lng}`).join(";")}` : ""),
      { anonymous: true },
    ),

  /**
   * Find a place by what people call it.
   *
   * Matches landmark names *and their aliases*, which is the whole reason the
   * gazetteer exists: nobody here gives a street address, they say Checkpoint
   * or Mile 17 Motor Park. Searching the fourteen zone names instead offers
   * her "Molyko" when she typed the name of a junction inside it.
   */
  search: (q: string) =>
    api.get<{ results: Landmark[] }>(`/geo/search?q=${encodeURIComponent(q)}`, {
      anonymous: true,
    }),

  /** Road closures, fuel queues, a landslide on the Soppo climb. */
  notices: () =>
    api.get<{
      notices: { message: string; messageFr: string | null; severity: string; zone: string | null }[];
    }>("/geo/notices", { anonymous: true }),
};

// --- what it costs ----------------------------------------------------------

/**
 * The fare, before anybody is asked to drive anywhere.
 *
 * `priceXaf` is cash and `mobilePriceXaf` is the same trip paid by phone. The
 * difference is the whole reason the discount exists and it belongs on screen,
 * not buried: the rider is being paid to choose the cheaper rail for us.
 */
export type Quote = {
  /** Codes, not objects — the API answers with the pair it priced. */
  fromZoneCode: string;
  toZoneCode: string;
  vehicleType: "MOTO" | "CAR";
  priceXaf: number;
  mobilePriceXaf: number;
  hillFare: boolean;
  source: "FIELD" | "FORMULA";
  /** The middle of the drop-off zone: where a list-chosen drop-off is taken. */
  toCentroid: { lat: number; lng: number };
  /**
   * Her own money off, on a ride paid by MoMo or Orange Money only: her first
   * ride, or a credit from a friend she invited. Null when there is none.
   */
  discount: { xaf: number; reason: "FIRST_RIDE" | "INVITE_CREDIT" } | null;
};

/** Her invite code and how it has gone. `enabled` false: show nothing. */
export type InviteState = {
  enabled: boolean;
  code: string | null;
  rewardXaf: number;
  firstRideXaf: number;
  invitedCount: number;
  rewardedCount: number;
  creditXaf: number;
  canRedeem: boolean;
  wasInvited: boolean;
};

export const invites = {
  mine: () => api.get<InviteState>("/me/invite"),
  redeem: (code: string) =>
    api.post<{ ok: true; inviterName: string | null; firstRideXaf: number }>("/me/invite/redeem", { code }),
};

/**
 * A road route from the API. `line` is [lng, lat] pairs for the map. `source`
 * is "estimate" when routing could only draw a straight line and guess.
 */
export type RouteInfo = {
  km: number;
  minutes: number;
  line: [number, number][];
  source: "osrm" | "estimate";
};

/** A trip's route right now: the taxi coming, the ride itself, or a preview. */
export type TripRoute = RouteInfo & { leg: "to_pickup" | "to_drop" | "journey" };

/** One row of the price list from where she is standing. */
export type FareFrom = {
  code: string;
  name: string;
  priceXaf: number;
  mobilePriceXaf: number;
  hillFare: boolean;
  distanceKm: number;
  source: "FIELD" | "FORMULA";
};

export const fares = {
  quote: (params: {
    fromLat: number;
    fromLng: number;
    toZone: string;
    vehicleType?: VehicleType;
    /** Stops on the way, priced into the fare. */
    stops?: { lat: number; lng: number }[];
  }) =>
    api.get<Quote>(
      `/fares/quote?fromLat=${params.fromLat}&fromLng=${params.fromLng}&toZone=${encodeURIComponent(params.toZone)}` +
        (params.vehicleType ? `&vehicleType=${params.vehicleType}` : "") +
        (params.stops?.length ? `&stops=${params.stops.map((s) => `${s.lat},${s.lng}`).join(";")}` : ""),
    ),

  /**
   * Every fare out of one zone, in one request.
   *
   * The endpoint's own comment says "this is the home screen", and for a long
   * time the home screen did not ask it: she saw a price for the places she
   * had been before and nothing at all for anywhere new. Anonymous, because
   * the price list is the argument for the app and should not need an account.
   */
  from: (zoneCode: string) =>
    api.get<{ from: { code: string; name: string }; destinations: FareFrom[] }>(
      `/fares/from/${encodeURIComponent(zoneCode)}`,
      { anonymous: true },
    ),
};

// --- how busy it is ---------------------------------------------------------

// --- Home and Work -----------------------------------------------------------

export type PlaceKind = "HOME" | "WORK";
export type SavedPlace = {
  kind: PlaceKind;
  label: string;
  lat: number;
  lng: number;
  zone: { code: string; name: string };
};

export const places = {
  mine: () => api.get<{ places: SavedPlace[] }>("/me/places"),
  set: (kind: PlaceKind, lat: number, lng: number) =>
    api.put<{ place: SavedPlace }>(`/me/places/${kind}`, { lat, lng }),
  remove: (kind: PlaceKind) => api.delete<{ ok: true }>(`/me/places/${kind}`),
};

export const demand = {
  /** A count of taxis near a point, never their positions. */
  nearby: (lat: number, lng: number) =>
    api.get<{ driversNearby: number; nearestDriverM: number | null }>(
      `/demand/nearby?lat=${lat}&lng=${lng}`,
    ),
};

// --- the trip ---------------------------------------------------------------

export type TripDriver = {
  name: string | null;
  /** Null once he has deleted his account: there is then nobody to ring. */
  phone: string | null;
  plate: string;
  rating: number;
  /** Zero means nobody has rated him yet: the 5.0 he starts on is not a rating. */
  ratingCount: number;
  tripCount: number;
  verified: boolean;
  hasSpareHelmet: boolean;
};

export type TripDetail = {
  id: string;
  status: TripStatus;
  priceXaf: number;
  paymentMethod: PaymentMethod;
  pickupLabel: string;
  dropLabel: string;
  from: { code: string; name: string };
  to: { code: string; name: string };
  /** Where those places are, for the map. Labels are for people. */
  pickup: { lat: number; lng: number };
  drop: { lat: number; lng: number };
  /** Set when she booked it for somebody else. */
  passenger?: { name: string; phone: string | null } | null;
  /** Stops on the way, in order. Empty for a ride straight there. */
  stops?: { lat: number; lng: number; label: string; zone: string }[];
  /**
   * Four digits, and only the rider ever sees them.
   *
   * She reads them out; he types what he is told. That direction is the whole
   * safety design — a driver who could see the PIN could start a trip with
   * somebody who never got in.
   */
  pin?: string;
  driver: TripDriver | null;
  /** Her stars for this ride, or null until she rates it. */
  riderStars?: number | null;
  /** Whether the money actually moved. "You paid" is only said when it did. */
  fare: Fare;
  needsHelmet: boolean;
  womanDriverOnly: boolean;
  requestedAt: string;
  acceptedAt: string | null;
  startedAt: string | null;
  completedAt: string | null;
};

export type Repeat = {
  zone: string;
  name: string;
  label: string;
  tripCount: number;
  priceXaf: number;
  mobilePriceXaf: number;
  hillFare: boolean;
};

export type BookRequest = {
  pickupLat: number;
  pickupLng: number;
  pickupLabel?: string;
  /** Where exactly she is waiting, in her words. */
  pickupNote?: string;
  toZone: string;
  /** Set when she chose the drop-off on the map rather than from the list. */
  dropLat?: number;
  dropLng?: number;
  dropLabel?: string;
  paymentMethod: PaymentMethod;
  /** Taxi unless she chose a moto where motos run. */
  vehicleType?: VehicleType;
  /** Up to two stops on the way, in order. */
  stops?: { lat: number; lng: number; label?: string }[];
  needsHelmet?: boolean;
  womanDriverOnly?: boolean;
  /** A ride for somebody else: who the driver collects and calls. */
  passenger?: { name: string; phone: string };
};

export const trips = {
  book: (body: BookRequest) =>
    api.post<{
      id: string;
      status: TripStatus;
      priceXaf: number;
      paymentMethod: PaymentMethod;
      pin: string;
      pickupLabel: string;
      dropLabel: string;
      hillFare: boolean;
      needsHelmet: boolean;
      womanDriverOnly: boolean;
    }>("/trips", body),

  get: (id: string) => api.get<TripDetail>(`/trips/${id}`),

  /**
   * Where she is, while her taxi is coming — the fallback for when the socket
   * is down. Only her driver is told, and only until the ride starts.
   */
  riderPosition: (id: string, lat: number, lng: number) =>
    api.post<{ ok: true }>(`/trips/${id}/rider-position`, { lat, lng }),

  /** The road right now: the taxi coming to her, then the ride itself. */
  route: (id: string) => api.get<TripRoute>(`/trips/${id}/route`),

  /** Her own history, newest first. Drives "go there again". */
  mine: (limit = 10) =>
    api.get<{ trips: TripDetail[]; nextBefore: string | null }>(`/trips?limit=${limit}`),

  /**
   * The trips she takes over and over, so booking one is a single tap.
   *
   * `label` is what she called the place last time, not what the gazetteer
   * calls it — the point of the row is recognition, not correctness.
   */
  repeats: (lat: number, lng: number) =>
    api.get<{
      from: { code: string; name: string };
      repeats: Repeat[];
    }>(`/trips/repeats?fromLat=${lat}&fromLng=${lng}`),

  cancel: (id: string, reason?: string) =>
    api.post<{ status: string }>(`/trips/${id}/cancel`, { reason }),

  /** A phone payment that did not go through: put the prompt on her phone again. */
  payAgain: (id: string) => api.post<{ fare: Fare }>(`/trips/${id}/pay-again`),

  rate: (id: string, stars: number, comment?: string) =>
    api.post<{ rated: true }>(`/trips/${id}/rate`, { stars, ...(comment ? { comment } : {}) }),

  /** Panic. Sends position with it, because "where" is the whole question. */
  sos: (id: string, body: { lat?: number; lng?: number; note?: string }) =>
    api.post<{ alertId: string; status: string; next: string; contactsTold: number }>(`/trips/${id}/sos`, body),
};

// --- letting somebody watch -------------------------------------------------

/**
 * A link her mother can open.
 *
 * Expires on its own — the API gives it six hours and half an hour of grace
 * after the trip ends. A share link that outlives the ride is a tracker.
 */
export type Share = {
  token: string;
  /** Relative — the app joins it to the API origin to make something sendable. */
  path: string;
  sharedWith: string | null;
  expiresAt: string;
};

export const share = {
  create: (tripId: string, sharedWith?: string) =>
    api.post<Share>(`/trips/${tripId}/share`, sharedWith ? { sharedWith } : {}),

  /** Who is watching, so the trip screen can say so by name. */
  list: (tripId: string) =>
    api.get<{
      shares: { token: string; sharedWith: string | null; viewCount: number; expiresAt: string }[];
    }>(`/trips/${tripId}/share`),

  /** Taking it back. The reason these are stored rather than signed. */
  revoke: (tripId: string, token: string) =>
    api.delete<{ revoked: true }>(`/trips/${tripId}/share/${token}`),
};
