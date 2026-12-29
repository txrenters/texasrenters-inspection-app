import { officeNoteByline, officeNoteFiles, officeNoteWhen } from '@/src/utils/office-notes';

/** The office's notes on a visit's job, on the phone (the office, 2026-12-29). People invented. */
describe('an office note on the phone', () => {
  it('says who wrote it and when, in Texas time', () => {
    expect(officeNoteByline({ author: 'John Example', source: 'APP', createdAt: '2026-12-17T20:38:00.000Z' })).toBe('John Example · Dec 17, 2:38 PM');
  });

  it('says a copy of Jobber’s is from Jobber, as it carries no name', () => {
    expect(officeNoteByline({ author: null, source: 'JOBBER', createdAt: '2026-12-17T20:38:00.000Z' })).toBe('From Jobber · Dec 17, 2:38 PM');
  });

  it('says only who when there is no time, or one that is not a time', () => {
    expect(officeNoteByline({ author: null, source: 'APP', createdAt: null })).toBe('Office');
    expect(officeNoteWhen('not a time')).toBe('');
  });

  it('counts the files that stay with the office, and says nothing of none', () => {
    expect(officeNoteFiles(0)).toBeNull();
    expect(officeNoteFiles(1)).toBe('1 file on this note, with the office');
    expect(officeNoteFiles(3)).toBe('3 files on this note, with the office');
  });
});
