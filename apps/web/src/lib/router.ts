import { useEffect, useState } from 'react';

/** Router mínimo por hash: #/panel, #/workflows/<instancia>/<id>?exec=<id>, #/agentes… */
export function useRoute(): string[] {
  const read = () => (location.hash.replace(/^#\/?/, '').split('?')[0] || 'panel').split('/').map(decodeURIComponent);
  const [parts, setParts] = useState(read);
  useEffect(() => {
    const on = () => setParts(read());
    addEventListener('hashchange', on);
    return () => removeEventListener('hashchange', on);
  }, []);
  return parts;
}

export const go = (path: string) => {
  location.hash = `/${path}`;
};

export const hashQuery = (): URLSearchParams => new URLSearchParams(location.hash.split('?')[1] ?? '');
