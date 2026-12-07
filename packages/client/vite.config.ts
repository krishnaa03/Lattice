import { fileURLToPath } from 'node:url'
import react from '@vitejs/plugin-react'
import { defineConfig, type Plugin } from 'vite'
import { startServer } from '@lattice/server'

const SYNC_PORT = 4001

function sync(): Plugin {
  return {
    name: 'lattice-sync',
    async configureServer(server) {
      const lattice = await startServer({ port: SYNC_PORT, dbPath: fileURLToPath(new URL('../../lattice.db', import.meta.url)) })
      server.httpServer?.once('close', () => void lattice.close())
    },
  }
}

export default defineConfig({
  plugins: [react(), sync()],
  server: { proxy: { '/rooms': { target: `ws://localhost:${SYNC_PORT}`, ws: true } } },
})
