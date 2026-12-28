// The headers of `Response.redirect()` are immutable
export const loader = ({ request }: { request: Request }) => Response.redirect(new URL('/headers', request.url), 302)
