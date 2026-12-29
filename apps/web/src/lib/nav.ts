import { Activity, Bell, Bot, ClipboardCheck, CreditCard, UsersRound, Building2, FileBarChart, Globe, HardDrive, HeartPulse, KeyRound, MessageCircle, Users, LayoutDashboard, Radio, Server, ServerCog, ShieldCheck, UserRound, Workflow, type LucideIcon } from 'lucide-react';

export type NavItem = { key: string; label: string; short: string; icon: LucideIcon };
export const NAV_GROUPS: { title: string; items: NavItem[] }[] = [
  {
    title: 'Operación',
    items: [
      { key: 'panel', label: 'Panel', short: 'Panel', icon: LayoutDashboard },
      { key: 'avisos', label: 'Avisos', short: 'Avisos', icon: Bell },
      { key: 'workflows', label: 'Workflows', short: 'Workflows', icon: Workflow },
      { key: 'agentes', label: 'Agentes IA', short: 'Agentes', icon: Bot },
      { key: 'ejecuciones', label: 'Ejecuciones', short: 'En vivo', icon: Activity },
    ],
  },
  {
    title: 'Pulso',
    items: [
      { key: 'pulso', label: 'Pulso de las webs', short: 'Pulso', icon: HeartPulse },
      { key: 'agente', label: 'Agente Connect', short: 'Agente', icon: MessageCircle },
    ],
  },
  {
    title: 'Clientes',
    items: [
      { key: 'clientes', label: 'Clientes', short: 'Clientes', icon: Users },
      { key: 'cobros', label: 'Cobros', short: 'Cobros', icon: CreditCard },
      { key: 'instancias', label: 'Conexiones n8n', short: 'n8n', icon: ServerCog },
      { key: 'monitores', label: 'Webs y APIs', short: 'Webs', icon: Globe },
      { key: 'vps', label: 'Servidores VPS', short: 'VPS', icon: HardDrive },
      { key: 'senales', label: 'Señales', short: 'Señales', icon: Radio },
      { key: 'informes', label: 'Informes', short: 'Informes', icon: FileBarChart },
    ],
  },
  {
    title: 'Control',
    items: [
      { key: 'aprobaciones', label: 'Aprobaciones', short: 'Aprobar', icon: ClipboardCheck },
      { key: 'servidores', label: 'Servidores MCP', short: 'MCP', icon: Server },
      { key: 'secretos', label: 'Secretos', short: 'Secretos', icon: KeyRound },
      { key: 'seguridad', label: 'Seguridad', short: 'Seguridad', icon: ShieldCheck },
    ],
  },
  {
    title: 'Cuenta',
    items: [
      { key: 'empresa', label: 'Empresa', short: 'Empresa', icon: Building2 },
      { key: 'equipo', label: 'Equipo', short: 'Equipo', icon: UsersRound },
      { key: 'perfil', label: 'Tu perfil', short: 'Perfil', icon: UserRound },
    ],
  },
];
export const NAV: NavItem[] = NAV_GROUPS.flatMap((g) => g.items);
/** Las cuatro secciones fijas de la barra inferior del móvil; el resto vive en «Más». */
export const MOBILE_TABS = ['panel', 'avisos', 'pulso', 'ejecuciones'];
