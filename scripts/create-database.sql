-- Create the database and the application account.
--
-- Run it once as a MySQL administrator:
--
--   mysql -u root -p < scripts/create-database.sql
--
-- IMPORTANT: replace REPLACE_WITH_A_RANDOM_PASSWORD below before running the
-- script. A published password on an account that owns the asset database is
-- an open door; this file ships a marker, never a usable credential.
--
-- Then put the same credentials in `.env`:
--
--   DB_HOST=127.0.0.1
--   DB_PORT=3306
--   DB_USER=dam
--   DB_PASSWORD=<the password you chose here>
--   DB_NAME=digital_management
--
-- The application creates the schema, the tables and the seed rows itself,
-- so this script only has to hand out the database and the account.

CREATE DATABASE IF NOT EXISTS digital_management
  CHARACTER SET utf8mb4
  COLLATE utf8mb4_unicode_ci;

-- The account owns one schema — the one this script has already created —
-- and needs no server-wide privilege. Both 'localhost' and '127.0.0.1' are
-- granted: with `skip_name_resolve=ON` the server matches the literal address
-- instead of the resolved name.
CREATE USER IF NOT EXISTS 'dam'@'localhost' IDENTIFIED BY 'REPLACE_WITH_A_RANDOM_PASSWORD';
CREATE USER IF NOT EXISTS 'dam'@'127.0.0.1' IDENTIFIED BY 'REPLACE_WITH_A_RANDOM_PASSWORD';
GRANT ALL PRIVILEGES ON digital_management.* TO 'dam'@'localhost';
GRANT ALL PRIVILEGES ON digital_management.* TO 'dam'@'127.0.0.1';

FLUSH PRIVILEGES;
