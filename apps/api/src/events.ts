import { EventEmitter } from 'node:events';
import type { LiveEvent } from '@nodaria/connect-shared';

/**
 * Bus de eventos en vivo por workspace.
 * F0: en memoria (un solo proceso). F1: misma interfaz sobre Redis pub/sub para escalar a varias instancias.
 */
export class EventBus {
  private emitter = new EventEmitter();

  constructor() {
    this.emitter.setMaxListeners(1000);
  }

  publish(workspaceId: string, event: LiveEvent): void {
    this.emitter.emit(`ws:${workspaceId}`, event);
    this.emitter.emit('*', workspaceId, event);
  }

  /** Escucha los eventos de todos los workspaces (motor de avisos). */
  onAny(fn: (workspaceId: string, e: LiveEvent) => void): () => void {
    this.emitter.on('*', fn);
    return () => this.emitter.off('*', fn);
  }

  subscribe(workspaceId: string, fn: (e: LiveEvent) => void): () => void {
    const key = `ws:${workspaceId}`;
    this.emitter.on(key, fn);
    return () => this.emitter.off(key, fn);
  }
}

export const now = () => new Date().toISOString();
