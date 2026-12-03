-- Stops on the way: drop a parcel at the post office, pick up a friend at
-- Malingo, then home. Up to two, in order, priced into the fare when booked.
-- JSON rather than a table: they are read and written only with their trip.
ALTER TABLE "Trip" ADD COLUMN "stops" JSONB;
