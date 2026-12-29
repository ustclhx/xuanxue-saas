import { createFileRoute } from '@tanstack/react-router'
import { submitAiPrompt } from '../../features/ai-prompt/http.ts'

export const Route = createFileRoute('/api/ai-prompt')({
  server: { handlers: { POST: ({ request }) => submitAiPrompt(request) } },
})
