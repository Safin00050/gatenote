// In-memory storage so it works on Vercel (read-only filesystem)
let notes = [];

export function writeNote(text, proof, author = 'anonymous') {
  const note = {
    id: Date.now(),
    text,
    author,
    temperature: proof.temperature,
    city: proof.city,
    time: new Date().toISOString()
  };
  notes.push(note);
  return note;
}

export function getNotes() {
  return notes;
}
