# The database: SQLite, Postgres or MySQL

Deir keeps its state (events, approvals, sessions, feature status, spend, accounts) in one database. By default
that is a SQLite file, `DEIR_HOME/deir.db`: nothing to install or set up, and the fastest choice on a laptop. A team that
runs the office on a server and already looks after a Postgres (16 is tested) or MySQL (8.4 is tested; MariaDB is
not supported) can keep it there instead.

## Choose a server

1. Make an empty database for Deir, owned by its own user. **One database for each `DEIR_HOME`**: two homes in one
   database would read each other's accounts, approvals and server link.

   ```sql
   -- Postgres
   CREATE USER deir PASSWORD '...';
   CREATE DATABASE deir OWNER deir;
   -- MySQL
   CREATE DATABASE deir;
   CREATE USER deir IDENTIFIED BY '...';
   GRANT ALL ON deir.* TO deir;
   ```

   MySQL lets a user like this create triggers only when the server runs with
   `--log-bin-trust-function-creators=1` (a parameter of the same name on hosted MySQL). Deir needs five tables' triggers
   for sync, and says so when the server refuses them.

2. Install the client, unless Deir runs from a clone or the Docker image (both have it): `npm install -g pg` or
   `npm install -g mysql2`.

3. Tell Deir the address, in one of two ways:
   - **On a computer:** run `deir data connect` in your own terminal. It asks for the address without showing it, tries the
     server, and keeps the address in `DEIR_HOME/deir-database.json`, readable only by you. The background office reads the same file.
   - **In a container:** set `DEIR_DATABASE_URL`. It wins over the file.

   The address is `postgres://user:password@host:5432/name` or `mysql://user:password@host:3306/name`, with
   special characters in the password percent-encoded (`@` is `%40`). For TLS add `?sslmode=require` (the certificate is
   checked; `verify-full` is the same), with `&sslrootcert=/path/ca.pem` for your own authority. `no-verify` encrypts
   without checking. Without `sslmode` the connection is not encrypted: fine on the same machine or a private network only.
   MySQL's own sign-in (`caching_sha2_password`) needs TLS from any other machine or container. The certificate a MySQL
   server makes for itself is signed by its `ca.pem`, for no host name in particular: use a certificate for the host name, or
   `no-verify` where you trust the network.

4. Restart the office: `deir service restart`.

`deir data status` shows the driver and the host, never the user, the password or the full address. `deir data disconnect`
goes back to `deir.db`.

## Bring your data along

Connecting starts empty. To copy what is in `deir.db`, stop the office and your agent sessions, then run
`deir data connect --copy`. It copies every table into the empty database in one transaction, checks the row
counts, and only then switches. `deir.db` is opened read-only and stays as it was. What is written to it
while the copy runs is not in the copy. There is no copy in the other direction.

With `DEIR_DATABASE_URL` set, `--copy` uses that address (`docker compose run --rm deir data connect --copy`).

## Good to know

- **Speed.** Every hook is a short process that opens its own connection, so a server makes each hook slower than
  SQLite does, more so the farther away it is. On a laptop, SQLite is the better choice.
- **The server is down.** Commands stop with one line that names the host. As with a SQLite file that cannot be opened, the guard
  hook refuses the agent's call, the other hooks do nothing, and nothing is written to `deir.db` instead. The office
  reconnects by itself.
- **One writer at a time**, as with SQLite: writes wait for each other for up to 5 seconds.
- **Clocks.** Keep the clock of the database server right (NTP): the sync queue is stamped with it.
- **MySQL's limits.** A project's folder can be at most 512 characters long, and names and ids 191.
- **Agents.** The guard refuses commands and file tools that name `deir-database.json` or `DEIR_DATABASE_URL`. A variable is
  visible to every program started from that shell, so on a computer where agents run, use the file.
- **Backups** are yours: Deir does not back up a server's database.
