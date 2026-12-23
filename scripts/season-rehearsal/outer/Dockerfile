# Postgres for the rehearsal: the official image, a clock that can be moved, and a server user
# with the runner's own number, so no step needs root on the data directory.
FROM postgres:17.6@sha256:00bc86618629af00d2937fdc5a5d63db3ff8450acf52f0636ec813c7f4902929 AS clock
RUN apt-get update -qq && apt-get install -y -qq --no-install-recommends gcc libc6-dev
COPY clock.c /clock.c
# Without a clock the cases still run, and U03 says that it did not follow.
RUN gcc -O2 -Wall -Wextra -shared -fPIC -o /rehearsal-clock.so /clock.c || : > /rehearsal-clock.so

FROM postgres:17.6@sha256:00bc86618629af00d2937fdc5a5d63db3ff8450acf52f0636ec813c7f4902929
COPY --from=clock /rehearsal-clock.so /usr/local/lib/rehearsal-clock.so
ARG RUN_UID=1001
ARG RUN_GID=1001
RUN groupmod -o -g "$RUN_GID" postgres && usermod -o -u "$RUN_UID" -g "$RUN_GID" postgres \
  && chown -R postgres:postgres /var/run/postgresql
USER postgres
