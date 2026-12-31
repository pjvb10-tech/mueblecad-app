-- Personas a las que quien administra dejó crear una cuenta con Google cuando el registro es por lista. Se suma a CORREOS_PERMITIDOS.
create table invitados (
  id uuid primary key default gen_random_uuid(),
  clave text not null unique,              -- correo en la forma en que se compara (ver online/servidor/correos.ts)
  correo text not null,                    -- como se escribió, en minúsculas
  nota text not null default '',
  invitado_por uuid references usuarios on delete set null,
  creado timestamptz not null default now()
);
