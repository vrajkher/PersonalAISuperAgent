export const now = () => new Date().toISOString()
export const india = (ms = Date.now()) => new Date(ms + 19800000).toISOString().slice(0, 16)
