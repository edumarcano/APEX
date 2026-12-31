import { useState } from 'react'
import { ArrowUp, Pencil } from 'lucide-react'
import { createRoot } from 'react-dom/client'
import '../index.css'
import { ProjectFlight } from '../portfolio/ProjectFlight'
import type { Journey, SkyProject } from '../portfolio/sky'

const projects: SkyProject[] = [
  {
    id: 'prj-8465',
    name: 'Paper Coast',
    color: '#498eff',
    cue: 'Print a foldout map\nTry the lighter paper stock before binding the next proof.',
    placement: 'focus',
    activity: { saved: 114, daysSinceEdit: 19, active: 6, weeks: 6 },
  },
  {
    id: 'prj-ce86',
    name: 'Evofera',
    color: '#28e6c9',
    cue: 'Open with the cuttlefish\nThe first draft explains camouflage too early. Let the reader see the color change before asking how it works.',
    placement: 'focus',
    activity: { saved: 41, daysSinceEdit: 0, active: 30, weeks: 5 },
  },
  {
    id: 'prj-a94d',
    name: 'Mimus',
    color: '#ffa044',
    cue: 'Rewrite the first encounter\nI cut the opening monologue. Start with the sound behind the door and see how long the silence can last.',
    placement: 'focus',
    activity: { saved: 20, daysSinceEdit: 2, active: 7, weeks: 1 },
  },
  {
    id: 'prj-548a',
    name: 'Glasshouse',
    color: '#74bbff',
    placement: 'deck',
    activity: { saved: 0, daysSinceEdit: 60, active: 0, weeks: 0 },
  },
  {
    id: 'prj-23ab',
    name: 'Wayfinder',
    color: '#ff749c',
    cue: 'Waiting for the playtest',
    placement: 'deck',
    activity: { saved: 9, daysSinceEdit: 12, active: 1, weeks: 1 },
  },
  {
    id: 'prj-3607',
    name: 'Blue Hour',
    color: '#b288ff',
    cue: 'Collect visual references',
    placement: 'deck',
    activity: { saved: 1, daysSinceEdit: 13, active: 1, weeks: 1 },
  },
  {
    id: 'prj-92ae',
    name: 'Atlas',
    color: '#f9cf66',
    cue: 'Review notes for Atlas',
    placement: 'deck',
    activity: { saved: 1, daysSinceEdit: 14, active: 1, weeks: 1 },
  },
  {
    id: 'prj-312c',
    name: 'Lantern',
    color: '#55ebfc',
    cue: 'Review notes for Lantern',
    placement: 'deck',
    activity: { saved: 8, daysSinceEdit: 15, active: 1, weeks: 1 },
  },
  {
    id: 'prj-2b78',
    name: 'Coast',
    color: '#94e6a0',
    cue: 'Review notes for Coast',
    placement: 'archived',
    activity: { saved: 15, daysSinceEdit: 16, active: 1, weeks: 1 },
  },
  {
    id: 'prj-4fa3',
    name: 'Fieldwork',
    color: '#ff855b',
    cue: 'Review notes for Fieldwork',
    placement: 'deck',
    activity: { saved: 1, daysSinceEdit: 17, active: 1, weeks: 1 },
  },
  {
    id: 'prj-5ef3',
    name: 'Winter garden',
    color: '#70aaff',
    cue: 'Review notes for Winter garden',
    placement: 'deck',
    activity: { saved: 8, daysSinceEdit: 18, active: 1, weeks: 1 },
  },
  {
    id: 'prj-650a',
    name: 'Orchard',
    color: '#cc9eff',
    cue: 'Review notes for Orchard',
    placement: 'deck',
    activity: { saved: 15, daysSinceEdit: 19, active: 1, weeks: 1 },
  },
]
const options = new URLSearchParams(location.search)
const route = options.get('travel')
const star = projects[1]
const initial: Journey | null =
  route === 'switch'
    ? { route, from: star, star: projects[2], direction: 1 }
    : route === 'return'
      ? { route, star }
      : route || location.hash === '#project'
        ? { route: 'enter', star: route === 'deck' ? projects[3] : star }
        : null
const frame = options.has('still') || route ? { clock: 0, elapsed: Number(options.get('t') ?? 10) } : undefined
const notes = [
  ['What if you could see the reef through its eyes?', 'Species'],
  ['Use a midnight palette for the deep sea chapter.', 'Visuals'],
  ['Ask Mira for the tidepool photos.', 'Later'],
  ['Keep the field notes in the margins, like a sketchbook.', 'Visuals'],
  ['Could each habitat have its own soundscape?', 'Unsorted'],
  ['Check the names of the reef species.', 'Species'],
  ['Find a reference for the mimic octopus.', 'Species'],
  ['Look up the spring tides.', 'Later'],
  ['Read the chapter aloud.', 'Unsorted'],
].map(([text, group]) => ({ text, group }))
type Note = { text: string; group: string }
type Content = { notes: Note[]; when?: string; reference?: string }

export function Study() {
  const content: Record<string, Content> = { [star.id]: { notes, when: '2 weeks ago', reference: 'Reef storyboard.pdf' } }
  const [drafts, setDrafts] = useState<Record<string, string>>({})
  const [added, setAdded] = useState<Record<string, Note[]>>({})
  function composer(id: string) {
    const text = drafts[id] ?? ''
    function save() {
      if (!text.trim()) return
      setAdded((old) => ({ ...old, [id]: [{ text: text.trim(), group: 'Unsorted' }, ...(old[id] ?? [])] }))
      setDrafts((old) => ({ ...old, [id]: '' }))
    }
    return (
      <form
        className="flight-jot"
        onSubmit={(e) => {
          e.preventDefault()
          save()
        }}
      >
        <Pencil />
        <textarea
          rows={1}
          aria-label="Write a thought"
          placeholder="Write a thought…"
          value={text}
          onChange={(e) => setDrafts({ ...drafts, [id]: e.target.value })}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault()
              save()
            }
          }}
        />
        <button disabled={!text.trim()} aria-label="Add thought">
          <ArrowUp />
        </button>
      </form>
    )
  }
  return <ProjectFlight projects={projects} initial={initial} frame={frame}
    study={{
      overview: (project) => <Overview key={project.id} project={project} content={content[project.id]} added={added[project.id] ?? []} />,
      composer: (id) => id ? composer(id) : <>{composer('general')}{added.general?.map((n, i) => <p key={i}>{n.text}</p>)}</>,
    }}
  />
}

createRoot(document.getElementById('root')!).render(<Study />)
function Overview({ project, content, added }: { project: SkyProject; content?: Content; added: Note[] }) {
  const [filter, setFilter] = useState({ name: '', count: added.length })
  const group = filter.count === added.length ? filter.name : ''
  const setGroup = (name: string) => setFilter({ name, count: added.length })
  const notes = [...added, ...(content?.notes ?? [])]
  const [title, detail] = project.cue?.split('\n') ?? []
  const groups = [...new Set(notes.map((n) => n.group))].sort((a, b) =>
    a === 'Unsorted' ? -1 : b === 'Unsorted' ? 1 : 0,
  )
  return (
    <div className="flight-work">
      {title && (
        <section className="flight-bookmark">
          <i />
          <div>
            Pick up here <small>{content?.when}</small>
          </div>
          <h2>{title}</h2>
          <p>{detail}</p>
        </section>
      )}
      {content?.reference && (
        <div className="flight-refs">
          References <span>{content.reference}</span>
        </div>
      )}
      <div className="flight-columns">
        <aside>
          <h2>Groups</h2>
          {groups.map((g) => (
            <button key={g} aria-pressed={g === group} onClick={() => setGroup(group === g ? '' : g)}>
              {g}
              <small>{notes.filter((n) => n.group === g).length}</small>
            </button>
          ))}
        </aside>
        <section>
          <h2>
            Thoughts <small>{notes.length}</small>
          </h2>
          <button aria-pressed={!group} onClick={() => setGroup('')}>
            All
          </button>{' '}
          {group}
          {notes
            .filter((n) => !group || n.group === group)
            .map((n, i) => (
              <p key={i}>{n.text}</p>
            ))}
        </section>
      </div>
    </div>
  )
}
