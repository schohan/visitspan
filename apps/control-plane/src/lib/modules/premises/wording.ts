// What the numbers are called at each type of place. Only words change, never what is counted. Safe to use in the browser.

export const LOCATION_TYPES = ["hotel", "warehouse", "mall", "office", "bus", "other"] as const;
export type LocationType = (typeof LOCATION_TYPES)[number];

export const locationTypes: Record<LocationType, string> = { hotel: "Hotel", warehouse: "Warehouse", mall: "Mall", office: "Office", bus: "Bus", other: "Other" };

const building = {
  entered: "Entered", exited: "Exited", inside: "People inside", stay: "Estimated average stay",
  entry: "Entry", exit: "Exit", traffic: "Entries and exits", both: "entries and exits", hours: "opening hours",
  nobody: "Nobody entered or exited", nobodyCame: "Nobody came",
};
export type Words = typeof building;

const bus: Words = {
  entered: "Boarded", exited: "Got off", inside: "On board", stay: "Estimated average ride",
  entry: "Boarded", exit: "Got off", traffic: "Boarding and getting off", both: "people boarding and getting off", hours: "service hours",
  nobody: "Nobody boarded or got off", nobodyCame: "Nobody boarded",
};

/** Older locations have no type. */
export const wordsFor = (type: LocationType | null | undefined): Words => (type === "bus" ? bus : building);
