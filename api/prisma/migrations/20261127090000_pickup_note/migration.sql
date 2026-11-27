-- Where exactly the rider is waiting, in her own words: "blue gate behind the
-- church". The pickup label names a landmark; at a motor park or a junction
-- that is still a hundred people, and the driver needs the rest.
ALTER TABLE "Trip" ADD COLUMN "pickupNote" TEXT;
