-- F6 · Portal del cliente y equipo.
-- Quien entra con una contraseña temporal (invitado por un administrador) debe cambiarla.
ALTER TABLE users ADD COLUMN must_change_password boolean NOT NULL DEFAULT false;
