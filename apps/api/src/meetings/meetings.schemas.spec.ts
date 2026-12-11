import { createMeetingSchema } from './meetings.schemas.js';

const valid = {
  title: 'Sprint planning',
  date: '2027-01-15T10:00:00.000Z',
  participants: ['bob@example.com', 'carol@example.com'],
};

describe('createMeetingSchema', () => {
  it('accepts a valid meeting and parses the date into a Date', () => {
    const result = createMeetingSchema.parse(valid);

    expect(result).toEqual({
      title: 'Sprint planning',
      date: new Date('2027-01-15T10:00:00.000Z'),
      participants: ['bob@example.com', 'carol@example.com'],
    });
  });

  it('accepts a date with a timezone offset', () => {
    const result = createMeetingSchema.parse({ ...valid, date: '2027-01-15T12:00:00+02:00' });

    expect(result.date).toEqual(new Date('2027-01-15T10:00:00.000Z'));
  });

  it('trims the title', () => {
    expect(createMeetingSchema.parse({ ...valid, title: '  Retro  ' }).title).toBe('Retro');
  });

  it('normalizes participant emails (trim + lowercase) and removes duplicates', () => {
    const result = createMeetingSchema.parse({
      ...valid,
      participants: [' Bob@Example.com', 'bob@example.com', 'CAROL@example.com'],
    });

    expect(result.participants).toEqual(['bob@example.com', 'carol@example.com']);
  });

  it('accepts an empty participants list', () => {
    expect(createMeetingSchema.parse({ ...valid, participants: [] }).participants).toEqual([]);
  });

  it.each([
    ['missing title', { date: valid.date, participants: valid.participants }],
    ['blank title', { ...valid, title: '   ' }],
    ['too long title', { ...valid, title: 'x'.repeat(201) }],
    ['missing date', { title: valid.title, participants: valid.participants }],
    ['non-ISO date', { ...valid, date: '15/01/2027' }],
    ['date without timezone', { ...valid, date: '2027-01-15T10:00:00' }],
    ['numeric date', { ...valid, date: 1800000000000 }],
    ['missing participants', { title: valid.title, date: valid.date }],
    ['participants not an array', { ...valid, participants: 'bob@example.com' }],
    ['invalid participant email', { ...valid, participants: ['not-an-email'] }],
    [
      'too many participants',
      { ...valid, participants: Array.from({ length: 101 }, (_, i) => `u${i}@example.com`) },
    ],
  ])('rejects %s', (_, input) => {
    expect(createMeetingSchema.safeParse(input).success).toBe(false);
  });
});
