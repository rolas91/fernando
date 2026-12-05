export type AssignmentQueryScope = {
  status?: string;
  search?: string;
  shiftId?: string;
};

/**
 * Builds the query params of the mobile assignments endpoints.
 *
 * `shiftId` scopes the documents of the response to a single shift. It is left
 * out when it is blank, so clients without a selected shift keep receiving the
 * documents allowed in every visible shift instead of an empty list.
 */
export function buildAssignmentQuery(scope: AssignmentQueryScope) {
  const query: Record<string, string> = {};
  if (scope.status) query.status = scope.status;
  const search = scope.search?.trim();
  if (search) query.search = search;
  const shiftId = scope.shiftId?.trim();
  if (shiftId) query.shiftId = shiftId;
  return query;
}

export function assignmentQueryString(query: Record<string, string>) {
  return Object.entries(query)
    .map(
      ([key, value]) =>
        `${encodeURIComponent(key)}=${encodeURIComponent(value)}`,
    )
    .join('&');
}
