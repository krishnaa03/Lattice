import { startServer } from './server.ts'

const server = await startServer({
  port: Number(process.env.PORT ?? 4001),
  dbPath: process.env.LATTICE_DB ?? 'lattice.db',
})
console.log(`lattice listening on ${server.port}`)

const stop = () => void server.close().then(() => process.exit(0))
process.once('SIGINT', stop)
process.once('SIGTERM', stop)
