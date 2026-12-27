export function loader({ request }: Route.LoaderArgs) {
  const location = '/wattsup' + new URL(request.url).search
  return new Response(null, { status: 308, headers: { Location: location } })
}
