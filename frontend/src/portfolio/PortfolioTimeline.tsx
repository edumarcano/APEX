import { pinCountLabel, timelineGroups, type TimelineWeek } from './data'
import { MaintenanceMerges, MarkList, type PinActions } from './ProjectActivity'
import type { TimelineMark } from './types'

export function PortfolioTimeline({ projectName, headingId, marks, weeks, hidden, ...actions }: {
  projectName: string; headingId: string; marks: TimelineMark[]; weeks: TimelineWeek[]; hidden: boolean
} & PinActions) {
  const groups = timelineGroups(marks, weeks)
  return <div className="portfolio-track" hidden={hidden}>
    {marks.length === 0 ? <p className="portfolio-quiet">No observed activity in this window</p> : <>
      <div className="portfolio-weeks">{groups.map((week) => {
        const count = [...new Set(week.marks.map((mark) => mark.item.id))].reduce((sum, id) => sum + (actions.pinCounts.get(id) ?? 0), 0)
        const releases = week.marks.filter((mark) => mark.item.kind === 'release')
        const prEvents = week.marks.length - releases.length
        const activity = week.marks.length === 1 ? week.marks[0].label : [
          releases.length > 0 && `${releases.length} ${releases.length === 1 ? 'release' : 'releases'}`,
          prEvents > 0 && `${prEvents} PR ${prEvents === 1 ? 'event' : 'events'}`,
        ].filter(Boolean).join(' · ')
        const label = [projectName, `week of ${week.label}`, activity, ...releases.map((mark) => mark.item.title),
          count > 0 && pinCountLabel(count)].filter(Boolean).join(', ')
        return <div key={week.start} className="portfolio-week">
          {week.marks.length > 0 && <details name={headingId}>
            <summary aria-label={label}>
              {activity}
              {releases.map((mark) => <span key={mark.id} className="portfolio-release-title">{mark.item.title}</span>)}
              {count > 0 && <span className="portfolio-pin-marker">{pinCountLabel(count)}</span>}
            </summary>
            <div className="portfolio-week-detail">
              <p className="portfolio-week-label">{week.label}</p>
              <WeekActivity marks={week.marks} {...actions} />
            </div>
          </details>}
        </div>
      })}</div>
      <div className="portfolio-compact">{groups.filter((week) => week.marks.length > 0).map((week) =>
        <section key={week.start}>
          <h3 className="portfolio-week-label">{week.label}</h3>
          <WeekActivity marks={week.marks} {...actions} />
        </section>)}</div>
    </>}
  </div>
}

function WeekActivity({ marks, ...actions }: { marks: TimelineMark[] } & PinActions) {
  const routineIds = new Set(marks.filter((mark) => mark.label === 'PR merged' && mark.item.routine &&
    !actions.pinCounts.has(mark.item.id)).map((mark) => mark.item.id))
  return <>
    <MarkList marks={marks.filter((mark) => !routineIds.has(mark.item.id))} {...actions} />
    <MaintenanceMerges marks={marks.filter((mark) => routineIds.has(mark.item.id))} {...actions} />
  </>
}
