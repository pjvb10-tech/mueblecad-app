-- Etapa 1. Pensado para no estorbar a las siguientes: todo cuelga de usuario_id, la clave es opcional (más adelante se podrá
-- entrar con otro método) y revision permite detectar ediciones simultáneas cuando un agente también escriba.
create table usuarios (
  id uuid primary key default gen_random_uuid(),
  nombre text not null unique,
  clave_hash text unique,
  creado timestamptz not null default now()
);

create table sesiones (
  hash text primary key,
  usuario_id uuid not null references usuarios on delete cascade,
  caduca timestamptz not null
);
create index sesiones_usuario on sesiones (usuario_id);

create table proyectos (
  id uuid primary key default gen_random_uuid(),
  usuario_id uuid not null references usuarios on delete cascade,
  nombre text not null,
  revision integer not null default 1,
  contenido bytea not null,               -- .mcad completo, gzip
  catalogo jsonb not null default '[]',   -- entradas de la biblioteca de texturas que usa el proyecto
  notas jsonb not null default '[]',      -- notas del dueño para quien construye
  faltan jsonb not null default '{}',     -- texturas usadas y las que el dueño todavía no ha subido
  publico bytea not null,                 -- lo que recibe un visitante, gzip
  publico_etag text not null,
  publico_version integer not null,
  creado timestamptz not null default now(),
  actualizado timestamptz not null default now()
);
create index proyectos_usuario on proyectos (usuario_id);

create table texturas (
  proyecto_id uuid not null references proyectos on delete cascade,
  archivo text not null,
  hash text not null,
  tipo text not null,
  datos bytea not null,
  primary key (proyecto_id, archivo)
);

create table enlaces (
  id uuid primary key default gen_random_uuid(),
  proyecto_id uuid not null references proyectos on delete cascade,
  token_hash text not null unique,
  etiqueta text not null default '',
  creado timestamptz not null default now(),
  caduca timestamptz,
  revocado timestamptz
);
create index enlaces_proyecto on enlaces (proyecto_id);

create table intentos (
  clave text primary key,
  desde timestamptz not null default now(),
  cuenta integer not null default 1
);
