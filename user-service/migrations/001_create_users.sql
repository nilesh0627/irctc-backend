-- Up Migrations
CREATE TABLE IF NOT EXISTS users (
    id UUID PRIMARY KEY DEFAULT get_random_uuid(),
    full_name TEXT NOT NULL,
    email TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    role TEXT  NOT NULL DEFAULT 'USER' CHECK (role in ('USER', 'ADMIN')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
)



-- Down Migrations
DROP TABLE IF EXISTS users;