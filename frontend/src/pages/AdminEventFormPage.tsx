import { useEffect, useRef, useState, type FormEvent, type JSX } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import { createEvent, updateEvent } from '../api/adminEventsApi';
import { ApiError } from '../api/errors';
import {
  getEventSeats,
  getUpcomingEvents,
  type EventSeatsResponse,
  type PublicEvent,
} from '../api/eventsApi';
import { Alert } from '../components/Alert';
import { EncoreDateTimePicker } from '../components/EncoreDateTimePicker';
import { PerforatedProgressLoader } from '../components/EncoreLoaders';
import { SeatMap } from '../components/SeatMap';
import { StageDiagram } from '../components/StageDiagram';
import { useApiClient } from '../hooks/useApiClient';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import { EVENT_CATEGORIES, getCategoryMeta, type EventCategory } from '../utils/categoryTheme';
import { generateUniqueEventCode } from '../utils/eventCode';

interface FormLocationState {
  event?: PublicEvent;
}

interface FormErrors {
  code?: string;
  name?: string;
  venue?: string;
  startsAt?: string;
  priceRupees?: string;
  layout?: string;
}

const CODE_REGEX = /^[A-Z0-9-]+$/;

const toDatetimeLocalValue = (isoOrMs: string | number): string => {
  const date = new Date(isoOrMs);
  if (Number.isNaN(date.getTime())) {
    return '';
  }
  const offsetMs = date.getTimezoneOffset() * 60_000;
  return new Date(date.getTime() - offsetMs).toISOString().slice(0, 16);
};

const defaultFutureLocalDatetime = (): string => toDatetimeLocalValue(Date.now() + 14 * 86_400_000);

/**
 * Create & Edit event form matching Encore Admin_ events.html:
 * - Auto-generated non-editable unique ENC-XXXXXX code on Add event
 * - Customized dark-theatre Date & Time Picker preventing previous dates
 * - Live Rows × Cols seat map preview in Create mode & read-only SeatMap preview in Edit mode
 */
export const AdminEventFormPage = (): JSX.Element => {
  const { id } = useParams<{ id: string }>();
  const isEdit = Boolean(id);
  const location = useLocation();
  const navigate = useNavigate();
  const apiClient = useApiClient();

  const routeState = (location.state as FormLocationState | null) ?? null;
  const routeEvent = routeState?.event;

  const [isLoading, setIsLoading] = useState(isEdit && !routeEvent);
  const [loadError, setLoadError] = useState<string | null>(null);

  const lastCreateLocationKeyRef = useRef<string>(location.key);

  const [code, setCode] = useState<string>(() =>
    isEdit ? (routeEvent?.code ?? '') : generateUniqueEventCode(),
  );
  const [name, setName] = useState(routeEvent?.name ?? '');
  const [category, setCategory] = useState<EventCategory>(routeEvent?.category ?? 'concert');
  const [venue, setVenue] = useState(routeEvent?.venue ?? '');
  const [startsAtLocal, setStartsAtLocal] = useState(
    routeEvent ? toDatetimeLocalValue(routeEvent.startsAt) : defaultFutureLocalDatetime(),
  );
  const [priceRupees, setPriceRupees] = useState(
    routeEvent ? String(Math.round(routeEvent.priceInPaise / 100)) : '',
  );

  const [rowsInput, setRowsInput] = useState('8');
  const [colsInput, setColsInput] = useState('12');

  const [editSeatsData, setEditSeatsData] = useState<EventSeatsResponse | null>(null);
  const [editSeatCapacityFallback, setEditSeatCapacityFallback] = useState<number>(
    routeEvent?.seatsAvailable ?? 0,
  );

  const [errors, setErrors] = useState<FormErrors>({});
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const knownCodesRef = useRef<Set<string>>(new Set());

  useDocumentTitle(isEdit ? `Encore Admin: edit ${name || 'event'}` : 'Encore Admin: add event');

  // Ensure a fresh unique ENC-XXXXXX code whenever entering/re-clicking Add event
  useEffect(() => {
    if (isEdit) return;
    let cancelled = false;

    if (lastCreateLocationKeyRef.current !== location.key) {
      lastCreateLocationKeyRef.current = location.key;
      setCode(generateUniqueEventCode(knownCodesRef.current));
    }

    getUpcomingEvents(apiClient)
      .then((response) => {
        if (cancelled) return;
        const existing = new Set(response.events.map((item) => item.code.toUpperCase()));
        knownCodesRef.current = existing;
        setCode((prev) =>
          existing.has(prev.toUpperCase()) ? generateUniqueEventCode(existing) : prev,
        );
      })
      .catch(() => {
        // Non-blocking: session-unique ENC-XXXXXX remains valid and 409 regenerates on submit
      });

    return () => {
      cancelled = true;
    };
  }, [apiClient, isEdit, location.key]);

  // Load event details (if missing from router state) and live seat occupancy in Edit mode
  useEffect(() => {
    if (!isEdit || !id) return;

    let cancelled = false;

    const loadEditContext = async (): Promise<void> => {
      try {
        if (!routeEvent || routeEvent.id !== id) {
          const response = await getUpcomingEvents(apiClient);
          if (cancelled) return;
          const found = response.events.find((item) => item.id === id);
          if (!found) {
            setLoadError('Event not found.');
            return;
          }
          setCode(found.code);
          setName(found.name);
          setCategory(found.category);
          setVenue(found.venue);
          setStartsAtLocal(toDatetimeLocalValue(found.startsAt));
          setPriceRupees(String(Math.round(found.priceInPaise / 100)));
          setEditSeatCapacityFallback(found.seatsAvailable);
          setLoadError(null);
        }

        const seatsRes = await getEventSeats(apiClient, id);
        if (!cancelled) {
          setEditSeatsData(seatsRes);
        }
      } catch (err: unknown) {
        if (!cancelled && (!routeEvent || routeEvent.id !== id)) {
          setLoadError(err instanceof Error ? err.message : 'Unable to load event.');
        }
      } finally {
        if (!cancelled) {
          setIsLoading(false);
        }
      }
    };

    void loadEditContext();
    return () => {
      cancelled = true;
    };
  }, [apiClient, id, isEdit, routeEvent]);

  const parsedRows = Number.parseInt(rowsInput, 10);
  const parsedCols = Number.parseInt(colsInput, 10);
  const layoutValid =
    Number.isSafeInteger(parsedRows) &&
    parsedRows >= 1 &&
    parsedRows <= 26 &&
    Number.isSafeInteger(parsedCols) &&
    parsedCols >= 1 &&
    parsedCols <= 40;
  const totalSeats = layoutValid ? parsedRows * parsedCols : 0;

  const adjustStepper = (
    setter: (value: string) => void,
    current: string,
    delta: number,
    max: number,
  ): void => {
    const num = Number.parseInt(current, 10) || 1;
    const next = Math.min(max, Math.max(1, num + delta));
    setter(String(next));
  };

  const handleSubmit = async (ev: FormEvent<HTMLFormElement>): Promise<void> => {
    ev.preventDefault();
    setSubmitError(null);

    const nextErrors: FormErrors = {};
    const normalizedCode = code.trim().toUpperCase();
    const trimmedName = name.trim();
    const trimmedVenue = venue.trim();
    const parsedDate = new Date(startsAtLocal);
    const priceNum = Number(priceRupees);

    if (normalizedCode.length === 0 || !CODE_REGEX.test(normalizedCode)) {
      nextErrors.code = 'Unable to generate a valid event code.';
    }

    if (trimmedName.length < 1) {
      nextErrors.name = 'Enter the event name.';
    }

    if (trimmedVenue.length < 1) {
      nextErrors.venue = 'Enter the venue.';
    }

    if (
      !startsAtLocal ||
      Number.isNaN(parsedDate.getTime()) ||
      parsedDate.getTime() <= Date.now()
    ) {
      nextErrors.startsAt = 'Choose a future date and time.';
    }

    if (priceRupees.trim() === '' || Number.isNaN(priceNum) || priceNum < 0) {
      nextErrors.priceRupees = 'Enter a ticket price of 0 or more.';
    }

    if (!isEdit && !layoutValid) {
      nextErrors.layout = 'Use 1 to 26 rows and 1 to 40 seats per row.';
    }

    setErrors(nextErrors);
    if (Object.keys(nextErrors).length > 0) {
      return;
    }

    const priceInPaise = Math.round(priceNum * 100);
    const startsAtIso = parsedDate.toISOString();

    setIsSubmitting(true);
    try {
      if (isEdit && id) {
        const updated = await updateEvent(apiClient, id, {
          code: normalizedCode,
          name: trimmedName,
          venue: trimmedVenue,
          category,
          startsAt: startsAtIso,
          priceInPaise,
        });
        navigate(`/admin/events/${updated.id}`, {
          state: {
            event: {
              id: updated.id,
              code: updated.code,
              name: updated.name,
              venue: updated.venue,
              category: updated.category,
              startsAt: updated.startsAt,
              priceInPaise: updated.priceInPaise,
              seatsAvailable: updated.seatsAvailable,
            },
            toastMessage: 'Changes saved.',
          },
        });
      } else {
        const created = await createEvent(apiClient, {
          code: normalizedCode,
          name: trimmedName,
          venue: trimmedVenue,
          category,
          startsAt: startsAtIso,
          priceInPaise,
          seatsAvailable: totalSeats,
        });
        knownCodesRef.current.add(created.code.toUpperCase());
        navigate(`/admin/events/${created.id}`, {
          state: {
            event: {
              id: created.id,
              code: created.code,
              name: created.name,
              venue: created.venue,
              category: created.category,
              startsAt: created.startsAt,
              priceInPaise: created.priceInPaise,
              seatsAvailable: created.seatsAvailable,
            },
            toastMessage: `“${created.name}” was added.`,
          },
        });
      }
    } catch (err: unknown) {
      if (err instanceof ApiError) {
        if (!isEdit && err.statusCode === 409) {
          knownCodesRef.current.add(normalizedCode);
          setCode(generateUniqueEventCode(knownCodesRef.current));
          setSubmitError(
            'That generated code was already in use — a fresh code has been assigned. Please try saving again.',
          );
        } else {
          setSubmitError(err.message);
        }
      } else {
        setSubmitError(err instanceof Error ? err.message : 'Unable to save event.');
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  if (isLoading) {
    return (
      <div className="encore-admin-main">
        <PerforatedProgressLoader message="Loading event…" />
      </div>
    );
  }

  if (loadError) {
    return (
      <div className="encore-admin-main">
        <p className="mb-4">
          <Link to="/admin" className="encore-focus hover:underline">
            ← Back
          </Link>
        </p>
        <Alert tone="error">{loadError}</Alert>
      </div>
    );
  }

  const categoryAccent = getCategoryMeta(category).accent;
  const editTakenSeats = editSeatsData?.takenSeats ?? [];
  const editMySeats = editSeatsData?.mySeats ?? [];
  const editBookedCount = editTakenSeats.length + editMySeats.length;
  const editFreeSeats = editSeatsData?.seatsAvailable ?? editSeatCapacityFallback;
  const editTotalSeats = editBookedCount + editFreeSeats;

  return (
    <div className="encore-admin-main">
      <p className="mb-3">
        <Link
          to={isEdit && id ? `/admin/events/${id}` : '/admin'}
          className="encore-focus hover:underline"
        >
          ← Back
        </Link>
      </p>

      <h1 className="encore-admin-h1">{isEdit ? 'Edit event' : 'Add event'}</h1>
      <p className="encore-admin-sub">
        {isEdit
          ? 'Changes apply to the event page and the seat map straight away.'
          : 'Fill in the details and set up the seating.'}
      </p>

      {submitError && (
        <div className="mb-4">
          <Alert tone="error">{submitError}</Alert>
        </div>
      )}

      <form onSubmit={(e) => void handleSubmit(e)} noValidate>
        <div className="encore-pan">
          <h2 className="encore-admin-h2">Event details</h2>
          <div className="encore-admin-fg">
            <div className="encore-admin-f">
              <label htmlFor="event-code">Event code</label>
              <input
                id="event-code"
                readOnly
                aria-readonly="true"
                className="encore-focus encore-admin-in"
                value={code}
                aria-invalid={Boolean(errors.code)}
              />
              <div className="encore-admin-msg" aria-live="polite">
                {errors.code ?? ''}
              </div>
            </div>

            <div className="encore-admin-f">
              <label htmlFor="event-name">Event name</label>
              <input
                id="event-name"
                className="encore-focus encore-admin-in"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Neon Parade Live"
                aria-invalid={Boolean(errors.name)}
              />
              <div className="encore-admin-msg" aria-live="polite">
                {errors.name ?? ''}
              </div>
            </div>

            <div className="encore-admin-f">
              <label htmlFor="event-category">Category</label>
              <select
                id="event-category"
                className="encore-focus encore-admin-in"
                value={category}
                onChange={(e) => setCategory(e.target.value as EventCategory)}
              >
                {EVENT_CATEGORIES.map((cat) => (
                  <option key={cat} value={cat}>
                    {getCategoryMeta(cat).label}
                  </option>
                ))}
              </select>
              <div className="encore-admin-msg" aria-live="polite" />
            </div>

            <div className="encore-admin-f">
              <label htmlFor="event-venue">Venue</label>
              <input
                id="event-venue"
                className="encore-focus encore-admin-in"
                value={venue}
                onChange={(e) => setVenue(e.target.value)}
                placeholder="Riverfront Arena"
                aria-invalid={Boolean(errors.venue)}
              />
              <div className="encore-admin-msg" aria-live="polite">
                {errors.venue ?? ''}
              </div>
            </div>

            <div className="encore-admin-f">
              <label htmlFor="event-starts-at">Date and time</label>
              <EncoreDateTimePicker
                id="event-starts-at"
                value={startsAtLocal}
                onChange={setStartsAtLocal}
                invalid={Boolean(errors.startsAt)}
                disablePast
              />
              <div className="encore-admin-msg" aria-live="polite">
                {errors.startsAt ?? ''}
              </div>
            </div>

            <div className="encore-admin-f">
              <label htmlFor="event-price">Ticket price (₹)</label>
              <input
                id="event-price"
                type="number"
                min={0}
                step={1}
                className="encore-focus encore-admin-in"
                value={priceRupees}
                onChange={(e) => setPriceRupees(e.target.value)}
                placeholder="1200"
                aria-invalid={Boolean(errors.priceRupees)}
              />
              <div className="encore-admin-msg" aria-live="polite">
                {errors.priceRupees ?? ''}
              </div>
            </div>
          </div>
        </div>

        {isEdit ? (
          <div
            className="encore-pan encore-admin-sec"
            style={{ ['--c' as string]: categoryAccent }}
          >
            <h2 className="encore-admin-h2">Seats and layout</h2>
            <p className="encore-admin-sub" style={{ marginTop: '-6px' }}>
              Seat capacity cannot be reduced here. To add more seats, open{' '}
              <Link to={`/admin/events/${id ?? ''}`} className="encore-focus underline">
                Manage event
              </Link>{' '}
              and use Add seats.
            </p>

            <div className="encore-admin-stats" style={{ marginBottom: '18px' }}>
              <div className="encore-admin-st">
                <small>Total seats</small>
                <b>{editTotalSeats}</b>
              </div>
              <div className="encore-admin-st">
                <small>Seats booked</small>
                <b>{editBookedCount}</b>
              </div>
              <div className="encore-admin-st">
                <small>Seats free</small>
                <b>{editFreeSeats}</b>
              </div>
            </div>

            <div className="encore-stg">
              <StageDiagram category={category} />
            </div>
            <SeatMap
              seatsAvailable={editFreeSeats}
              takenSeats={editTakenSeats}
              mySeats={editMySeats}
              selectedSeats={[]}
              onToggleSeat={() => {}}
              disabled
              legendMode="admin"
            />
          </div>
        ) : (
          <div
            className="encore-pan encore-admin-sec"
            style={{ ['--c' as string]: categoryAccent }}
          >
            <h2 className="encore-admin-h2">Seats and layout</h2>
            <p className="encore-admin-sub" style={{ marginTop: '-6px' }}>
              Set the rows and seats per row. The seat map and stage below update as you type.
            </p>

            <div
              className="encore-admin-fg"
              style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))' }}
            >
              <div className="encore-admin-f">
                <label htmlFor="event-rows">Rows (1 to 26)</label>
                <div className="encore-admin-stp">
                  <button
                    type="button"
                    aria-label="Fewer rows"
                    className="encore-focus"
                    onClick={() => adjustStepper(setRowsInput, rowsInput, -1, 26)}
                  >
                    −
                  </button>
                  <input
                    id="event-rows"
                    type="number"
                    min={1}
                    max={26}
                    className="encore-focus encore-admin-in"
                    value={rowsInput}
                    onChange={(e) => setRowsInput(e.target.value)}
                    aria-invalid={Boolean(errors.layout)}
                  />
                  <button
                    type="button"
                    aria-label="More rows"
                    className="encore-focus"
                    onClick={() => adjustStepper(setRowsInput, rowsInput, 1, 26)}
                  >
                    +
                  </button>
                </div>
              </div>

              <div className="encore-admin-f">
                <label htmlFor="event-cols">Seats per row (1 to 40)</label>
                <div className="encore-admin-stp">
                  <button
                    type="button"
                    aria-label="Fewer seats per row"
                    className="encore-focus"
                    onClick={() => adjustStepper(setColsInput, colsInput, -1, 40)}
                  >
                    −
                  </button>
                  <input
                    id="event-cols"
                    type="number"
                    min={1}
                    max={40}
                    className="encore-focus encore-admin-in"
                    value={colsInput}
                    onChange={(e) => setColsInput(e.target.value)}
                    aria-invalid={Boolean(errors.layout)}
                  />
                  <button
                    type="button"
                    aria-label="More seats per row"
                    className="encore-focus"
                    onClick={() => adjustStepper(setColsInput, colsInput, 1, 40)}
                  >
                    +
                  </button>
                </div>
              </div>

              <div className="encore-admin-f">
                <span className="block text-sm font-semibold mb-1.5">Total seats</span>
                <div className="encore-admin-tot">{layoutValid ? totalSeats : '–'}</div>
              </div>
            </div>

            <div className="encore-admin-msg" aria-live="polite">
              {errors.layout ?? (!layoutValid ? 'Use 1 to 26 rows and 1 to 40 seats per row.' : '')}
            </div>

            {layoutValid && (
              <div className="mt-4">
                <div className="encore-stg">
                  <StageDiagram category={category} />
                </div>
                <SeatMap
                  seatsAvailable={totalSeats}
                  takenSeats={[]}
                  mySeats={[]}
                  selectedSeats={[]}
                  onToggleSeat={() => {}}
                  disabled
                  legendMode="admin"
                  gridRows={parsedRows}
                  gridCols={parsedCols}
                />
              </div>
            )}
          </div>
        )}

        {isSubmitting && <PerforatedProgressLoader inline message="Saving event…" />}

        <div className="encore-admin-bar-actions">
          <button
            type="submit"
            disabled={isSubmitting}
            className={`encore-focus encore-admin-btn encore-btn-ticket${isSubmitting ? ' is-busy' : ''}`}
          >
            {isSubmitting ? 'Saving...' : isEdit ? 'Save changes' : 'Add event'}
          </button>
          <Link
            to={isEdit && id ? `/admin/events/${id}` : '/admin'}
            className="encore-focus encore-admin-btn is-ghost"
          >
            Cancel
          </Link>
        </div>
      </form>
    </div>
  );
};
