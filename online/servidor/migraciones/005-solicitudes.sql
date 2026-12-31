-- Quien entró con Google sin estar autorizado, a la espera de lo que decida quien administra. No es una cuenta: no da acceso a nada.
-- Al aprobarla, el correo pasa a `invitados` y la fila se borra.
create table solicitudes (
  id uuid primary key default gen_random_uuid(),
  sub text not null unique,                -- identificador de la cuenta de Google
  clave text not null,                     -- correo en la forma en que se compara (ver online/servidor/correos.ts)
  correo text not null,
  estado text not null default 'pendiente' check (estado in ('pendiente', 'rechazada')),
  creado timestamptz not null default now(),
  caduca timestamptz not null
);
create index solicitudes_clave on solicitudes (clave);
