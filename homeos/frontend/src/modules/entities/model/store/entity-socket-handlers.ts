import type { Socket } from 'socket.io-client'
import type { EntitySocketHandlerContext, EntitySocketSyncState } from '@/modules/entities/model/entity'
import { bindEntitySocketDomainEvents } from './entity-socket-domain-events'
import { bindEntitySocketHaSync } from './entity-socket-ha-sync'
import { bindEntitySocketLifecycle } from './entity-socket-lifecycle'

/* 原 entity-ws-bind.ts 的实现 */

export function bindEntitySocketHandlers(
  socket: Socket,
  ctx: EntitySocketHandlerContext,
  sync: EntitySocketSyncState,
): void {
  bindEntitySocketLifecycle(socket, ctx, sync)
  bindEntitySocketHaSync(socket, ctx, sync)
  bindEntitySocketDomainEvents(socket, ctx)
}
