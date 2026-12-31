-- Comentarios sobre los muebles y avisos por correo a quien administra.
-- Los enlaces que ya existen, y los que cree una versión anterior del programa, quedan sin comentarios para nadie.
alter table enlaces add column comentarios text not null default 'no' check (comentarios in ('no', 'cuentas', 'leer', 'escribir'));

create table comentarios (
  id uuid primary key default gen_random_uuid(),
  proyecto_id uuid not null references proyectos on delete cascade,
  hilo_id uuid references comentarios on delete cascade,      -- vacío: abre una conversación; si no, la responde
  autor_id uuid references usuarios on delete set null,       -- vacío: visitante sin cuenta
  papel text not null check (papel in ('dueno', 'agente', 'cuenta', 'visita')),
  nombre text not null default '',                            -- el que escribió la persona, nunca su correo; en «agente», el programa
  texto text not null,                                        -- vacío: borrado, pero con respuestas de otras personas
  pieza text,                                                 -- id de la pieza; puede dejar de existir en el diseño
  pieza_nombre text,
  donde jsonb,                                                -- punto dentro de la pieza, de 0 a 1 en cada eje
  resuelto timestamptz,
  avisado boolean not null default false,
  creado timestamptz not null default now()
);
create index comentarios_proyecto on comentarios (proyecto_id, creado);
create index comentarios_hilo on comentarios (hilo_id);
create index comentarios_autor on comentarios (autor_id);
create index comentarios_por_avisar on comentarios (creado) where not avisado;

-- Las solicitudes que ya estaban no generan un correo.
alter table solicitudes add column avisado boolean not null default true;
alter table solicitudes alter column avisado set default false;

create table avisos_correo (
  unico boolean primary key default true check (unico),
  activo boolean not null default true,
  ultimo timestamptz,                      -- último intento: marca el agrupamiento
  dia date,
  enviados integer not null default 0,     -- intentos de ese día
  fallo boolean not null default false
);
insert into avisos_correo default values;
