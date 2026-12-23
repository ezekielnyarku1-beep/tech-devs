// Resolves to the response body, or throws { error?, fields? } ready to show in a form.
export async function api(path, body) {
  let res;
  try {
    res = await fetch(`/api${path}`, body && {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  } catch {
    throw { error: 'Can’t reach the server. Check your connection, then try again.' };
  }
  const data = await res.json().catch(() => null);
  if (!res.ok) throw data ?? { error: 'The server isn’t responding. Try again in a moment.' };
  return data;
}
