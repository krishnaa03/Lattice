import { useEffect, useRef, useState } from 'react'
import { bind, colorOf, type Presence } from './binding.ts'
import { monaco } from './monaco.ts'

const site = crypto.randomUUID().slice(0, 8)
const name = `guest-${site.slice(0, 4)}`
const room = location.hash.slice(1).replace(/[^\w-]/g, '').slice(0, 64) || crypto.randomUUID().slice(0, 8)
history.replaceState(null, '', `#${room}`)
const url = `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/rooms/${room}?site=${site}`

export function App() {
  const host = useRef<HTMLElement>(null)
  const [presence, setPresence] = useState<Presence>({ status: 'connecting', cursors: [] })
  const [copied, setCopied] = useState(false)

  useEffect(() => {
    const editor = monaco.editor.create(host.current!, {
      language: 'typescript',
      theme: 'vs-dark',
      automaticLayout: true,
      fontSize: 14,
      minimap: { enabled: false },
      padding: { top: 16 },
      scrollBeyondLastLine: false,
    })
    const unbind = bind(editor, url, site, name, setPresence)
    editor.focus()
    return () => {
      unbind()
      editor.dispose()
    }
  }, [])

  const share = () => void navigator.clipboard.writeText(location.href).then(() => setCopied(true))

  return (
    <div className="app">
      <header>
        <h1>Lattice</h1>
        <span className="room">#{room}</span>
        <span className={`status ${presence.status}`}>{presence.status}</span>
        <ul className="peers">
          <li className="peer you">{name} (you)</li>
          {presence.cursors.map((cursor) => (
            <li key={cursor.site} className={`peer color-${colorOf(cursor.site)}`}>
              {cursor.name}
            </li>
          ))}
        </ul>
        <button type="button" onClick={share}>
          {copied ? 'Link copied' : 'Share link'}
        </button>
      </header>
      <main ref={host} className="editor" />
    </div>
  )
}
