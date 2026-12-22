# Postgres for the rehearsal: the official image, a clock that can be moved, and a server user
# with the runner's own number, so no step needs root on the data directory.
FROM postgres:17.6@sha256:00bc86618629af00d2937fdc5a5d63db3ff8450acf52f0636ec813c7f4902929
ARG RUN_UID=1001
ARG RUN_GID=1001
RUN apt-get update -qq \
  && apt-get install -y -qq --no-install-recommends libfaketime \
  && clock="$(find /usr/lib -name libfaketime.so.1 | head -n 1)" \
  && test -n "$clock" && ln -s "$clock" /usr/local/lib/rehearsal-clock.so \
  && groupmod -o -g "$RUN_GID" postgres && usermod -o -u "$RUN_UID" -g "$RUN_GID" postgres \
  && chown -R postgres:postgres /var/run/postgresql
USER postgres
