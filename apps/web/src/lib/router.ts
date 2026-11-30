import { useEffect, useState } from 'react';

/** Router mínimo por hash: #/flujos, #/flujos/<id>, #/servidores, #/secretos, #/seguridad */
export function useRoute(): string[] {
  const read = () => (location.hash.replace(/^#\/?/, '') || 'flujos').split('/');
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
