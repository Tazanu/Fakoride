/**
 * The Fako gazetteer.
 *
 * This file is the asset no competitor flying in from Douala will build: the
 * places people in Buea actually name, and how high up the mountain each one is.
 *
 * ---------------------------------------------------------------------------
 * WARNING — these coordinates and elevations are DESK ESTIMATES.
 * They are close enough to develop against and not close enough to launch on.
 * Replace every one with a GPS point taken standing at the spot, during the
 * two weeks of field work, before a single rider installs the app.
 * ---------------------------------------------------------------------------
 */

export type ZoneSeed = {
  code: string;
  name: string;
  town: string;
  lat: number;
  lng: number;
  /** Metres above sea level. This is what turns a fare into a hill fare. */
  elevationM: number;
  landmarks: LandmarkSeed[];
};

export type LandmarkSeed = {
  name: string;
  aliases?: string[];
  lat: number;
  lng: number;
  isPickupPoint?: boolean;
};

/**
 * Launch corridor first: Mile 17 → Checkpoint → Molyko → Malingo → UB, then the
 * upslope zones that carry the hill rate, then the neighbours we will need next.
 */
export const ZONES: ZoneSeed[] = [
  {
    code: "MILE17",
    name: "Mile 17",
    town: "Buea",
    lat: 4.135,
    lng: 9.29,
    elevationM: 380,
    landmarks: [
      { name: "Mile 17 Motor Park", aliases: ["Motor Park", "Mile 17 Park"], lat: 4.135, lng: 9.29 },
      { name: "Mile 17 Roundabout", aliases: ["Mile 17 Junction"], lat: 4.1356, lng: 9.2893 },
    ],
  },
  {
    code: "BOMAKA",
    name: "Bomaka",
    town: "Buea",
    lat: 4.143,
    lng: 9.287,
    elevationM: 420,
    landmarks: [
      { name: "Faculty of Health Sciences", aliases: ["FHS", "Health Sciences"], lat: 4.1434, lng: 9.2868 },
      { name: "Bomaka Junction", lat: 4.1428, lng: 9.2876 },
    ],
  },
  {
    code: "CHECKPOINT",
    name: "Checkpoint",
    town: "Buea",
    lat: 4.1531,
    lng: 9.2764,
    elevationM: 470,
    landmarks: [
      { name: "Checkpoint", aliases: ["Check Point", "CP"], lat: 4.1531, lng: 9.2764 },
      { name: "Buea Road Checkpoint Market", aliases: ["Checkpoint Market"], lat: 4.1536, lng: 9.2758 },
    ],
  },
  {
    code: "MOLYKO",
    name: "Molyko",
    town: "Buea",
    lat: 4.1552,
    lng: 9.274,
    elevationM: 500,
    landmarks: [
      { name: "Molyko Stadium", aliases: ["Stadium"], lat: 4.1544, lng: 9.2751 },
      { name: "Bongo Square", aliases: ["Bonjo Square"], lat: 4.1558, lng: 9.2733 },
      { name: "Dirty South", lat: 4.1565, lng: 9.2748 },
    ],
  },
  {
    code: "MALINGO",
    name: "Malingo",
    town: "Buea",
    lat: 4.1569,
    lng: 9.2721,
    elevationM: 520,
    landmarks: [
      { name: "Malingo Junction", aliases: ["Malingo"], lat: 4.1569, lng: 9.2721 },
      { name: "Sandpit", lat: 4.1576, lng: 9.2714 },
    ],
  },
  {
    code: "UB",
    name: "University of Buea",
    town: "Buea",
    lat: 4.1592,
    lng: 9.2694,
    elevationM: 540,
    landmarks: [
      { name: "UB Main Gate", aliases: ["First Gate", "University Gate"], lat: 4.1592, lng: 9.2694 },
      { name: "UB Junction", aliases: ["Mile 16 Junction UB"], lat: 4.1585, lng: 9.2702 },
      { name: "UB Car Park", aliases: ["Library Car Park"], lat: 4.1601, lng: 9.2686, isPickupPoint: true },
    ],
  },
  {
    code: "GREAT_SOPPO",
    name: "Great Soppo",
    town: "Buea",
    lat: 4.1596,
    lng: 9.2493,
    elevationM: 700,
    landmarks: [
      { name: "Great Soppo Market", aliases: ["Soppo Market"], lat: 4.1596, lng: 9.2493 },
      { name: "Soppo Junction", lat: 4.1589, lng: 9.2505 },
    ],
  },
  {
    code: "BONDUMA",
    name: "Bonduma",
    town: "Buea",
    lat: 4.1655,
    lng: 9.256,
    elevationM: 660,
    landmarks: [{ name: "Bonduma Junction", lat: 4.1655, lng: 9.256 }],
  },
  {
    code: "FEDERAL_QUARTER",
    name: "Federal Quarter",
    town: "Buea",
    lat: 4.162,
    lng: 9.243,
    elevationM: 800,
    landmarks: [{ name: "Federal Quarter", aliases: ["Fed Quarters"], lat: 4.162, lng: 9.243 }],
  },
  {
    code: "BUEA_TOWN",
    name: "Buea Town",
    town: "Buea",
    lat: 4.16,
    lng: 9.232,
    elevationM: 870,
    landmarks: [
      { name: "Buea Town Market", lat: 4.16, lng: 9.232 },
      { name: "Chief's Palace", aliases: ["Palace"], lat: 4.1607, lng: 9.2312 },
    ],
  },
  {
    code: "BOKWAONGO",
    name: "Bokwaongo",
    town: "Buea",
    lat: 4.17,
    lng: 9.236,
    elevationM: 950,
    landmarks: [{ name: "Bokwaongo Junction", aliases: ["Upper Farms"], lat: 4.17, lng: 9.236 }],
  },
  {
    code: "MUEA",
    name: "Muea",
    town: "Buea",
    lat: 4.175,
    lng: 9.314,
    elevationM: 450,
    landmarks: [{ name: "Muea Market", lat: 4.175, lng: 9.314 }],
  },
  {
    code: "MILE16",
    name: "Mile 16 Bolifamba",
    town: "Buea",
    lat: 4.119,
    lng: 9.302,
    elevationM: 300,
    landmarks: [{ name: "Mile 16 Motor Park", aliases: ["Bolifamba Park"], lat: 4.119, lng: 9.302 }],
  },
  {
    code: "MUTENGENE",
    name: "Mutengene",
    town: "Mutengene",
    lat: 4.0925,
    lng: 9.3153,
    elevationM: 120,
    landmarks: [{ name: "Mutengene Junction", aliases: ["Mutengene Park"], lat: 4.0925, lng: 9.3153 }],
  },

  // --- Limbe and Tiko -------------------------------------------------------
  // Placed from named points in OpenStreetMap (November 2026), with heights
  // read off the SRTM 30 m survey rather than guessed — so these six are a
  // step better than the desk estimates above, and still not a GPS fix taken
  // standing at the park. Limbe and Tiko still run bikes: these codes are the
  // ones MOTO_ZONES is for.
  {
    code: "LIMBE_DOWN_BEACH",
    name: "Down Beach",
    town: "Limbe",
    lat: 4.0105,
    lng: 9.212,
    elevationM: 10,
    landmarks: [
      { name: "Limbe Old Market", aliases: ["Down Beach", "Fish Market"], lat: 4.0105, lng: 9.2147 },
      { name: "Limbe Botanic Garden", aliases: ["Botanic Garden"], lat: 4.0127, lng: 9.2003 },
    ],
  },
  {
    code: "LIMBE_MILE2",
    name: "Mile 2",
    town: "Limbe",
    lat: 4.03,
    lng: 9.21,
    elevationM: 55,
    landmarks: [
      { name: "Mile 2 Taxi Stand", aliases: ["Mile 2", "Buea taxi stand"], lat: 4.0336, lng: 9.2105 },
      { name: "Limbe Regional Hospital", aliases: ["Regional Hospital"], lat: 4.0228, lng: 9.2085 },
    ],
  },
  {
    code: "LIMBE_MILE4",
    name: "Mile 4 Bonadikombo",
    town: "Limbe",
    lat: 4.058,
    lng: 9.23,
    elevationM: 230,
    landmarks: [
      { name: "Mile 4 Motor Park", aliases: ["Mile 4 Park", "Gare routière"], lat: 4.0591, lng: 9.2329 },
      { name: "Bonadikombo", aliases: ["Mile 4"], lat: 4.0566, lng: 9.2242 },
    ],
  },
  {
    code: "LIMBE_BOTA",
    name: "Bota",
    town: "Limbe",
    lat: 4.013,
    lng: 9.176,
    elevationM: 35,
    landmarks: [
      { name: "Isokolo Market", aliases: ["Isoloko", "Bota Market"], lat: 4.0191, lng: 9.1741 },
      { name: "Bota Land", aliases: ["Bota"], lat: 4.0107, lng: 9.1763 },
    ],
  },
  {
    code: "LIMBE_MIDDLE_FARMS",
    name: "Middle Farms",
    town: "Limbe",
    lat: 4.023,
    lng: 9.196,
    elevationM: 35,
    landmarks: [
      { name: "CDC Hospital Limbe", aliases: ["CDC Hospital"], lat: 4.0251, lng: 9.1957 },
      { name: "AIMS Cameroon", aliases: ["AIMS"], lat: 4.0201, lng: 9.1963 },
      { name: "Limbe Wildlife Centre", aliases: ["Wildlife Centre", "Zoo"], lat: 4.0169, lng: 9.1975 },
    ],
  },
  {
    code: "TIKO_TOWN",
    name: "Tiko Town",
    town: "Tiko",
    lat: 4.078,
    lng: 9.362,
    elevationM: 30,
    landmarks: [
      { name: "Tiko Town", aliases: ["Tiko"], lat: 4.0756, lng: 9.365 },
      { name: "CDC Hospital Tiko", aliases: ["Tiko Hospital"], lat: 4.0825, lng: 9.3546 },
    ],
  },
];

/**
 * Fares people actually quote today, used to calibrate the seed formula and as
 * regression cases in the tests. Treat as hearsay until the corridor is walked.
 */
export const OBSERVED_FARES: { from: string; to: string; xaf: number }[] = [
  { from: "CHECKPOINT", to: "UB", xaf: 250 },
  { from: "CHECKPOINT", to: "MILE17", xaf: 300 },
  { from: "MOLYKO", to: "GREAT_SOPPO", xaf: 450 },
];
