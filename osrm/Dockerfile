# Road routing for Fako Ride: OSRM over Fako Division's roads.
#
# Built in three stages so the running image holds only the prepared graph:
#
#   1. cut    download OpenStreetMap's Cameroon extract (Geofabrik, ~225 MB)
#             and cut out a box around Fako Division with osmium
#   2. graph  turn that into an OSRM road graph with the car profile
#   3. run    serve it on port 5000
#
# Cutting first is what makes this cheap. All of Cameroon needs several GB of
# memory to prepare; Fako alone needs a fraction of that, builds in a minute or
# two, and runs comfortably on Render's smallest paid instance.
#
# The data is whatever OpenStreetMap holds on the day it is built. To pick up
# roads somebody has since mapped in Buea, rebuild — on Render, "Clear build
# cache & deploy". Missing roads are fixed in OpenStreetMap itself, not here.

ARG OSRM_IMAGE=ghcr.io/project-osrm/osrm-backend:v5.27.1

FROM debian:bookworm-slim AS cut
RUN apt-get update \
 && apt-get install -y --no-install-recommends osmium-tool curl ca-certificates \
 && rm -rf /var/lib/apt/lists/*
# Fako Division with a margin: Idenau in the west, Muyuka in the north-east,
# Tiko and the creeks in the south-east, Limbe and the coast in the south.
# west,south,east,north in degrees.
ARG FAKO_BBOX=8.90,3.90,9.55,4.40
RUN curl -fsSL -o /cameroon.osm.pbf https://download.geofabrik.de/africa/cameroon-latest.osm.pbf \
 && osmium extract --bbox "$FAKO_BBOX" --strategy complete_ways /cameroon.osm.pbf -o /fako.osm.pbf \
 && rm /cameroon.osm.pbf

FROM ${OSRM_IMAGE} AS graph
COPY --from=cut /fako.osm.pbf /data/fako.osm.pbf
# Multi-level Dijkstra: quick to prepare, quick to answer, and what the
# routed server below is told to use.
RUN osrm-extract -p /opt/car.lua /data/fako.osm.pbf \
 && osrm-partition /data/fako.osrm \
 && osrm-customize /data/fako.osrm \
 && rm /data/fako.osm.pbf

FROM ${OSRM_IMAGE}
COPY --from=graph /data /data
EXPOSE 5000
# --max-table-size: dispatch asks one table of at most a handful of drivers.
CMD ["osrm-routed", "--algorithm", "mld", "--max-table-size", "50", "/data/fako.osrm"]
