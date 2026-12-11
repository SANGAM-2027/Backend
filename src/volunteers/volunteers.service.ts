import { Injectable } from '@nestjs/common';
import { actingRoleKey, hasEditionPermission, type Actor } from '../auth/edition-scope.js';
import { ApiProblem, forbidden } from '../http/api-problem.js';
import { decodeCursor, paginate, type Page } from '../http/cursor.js';
import { inTransaction } from '../http/persistence-errors.js';
import type { CreateAssignmentBody, ListVolunteersQuery, OwnAssignmentsQuery } from './volunteers.schemas.js';
import { VolunteersRepository, type AssignmentRow, type OwnAssignmentRow } from './volunteers.repository.js';

export const VOLUNTEER_MANAGE = 'volunteer.manage';
export const ASSIGNMENT_MANAGE = 'volunteer.assignment.manage';
export const ASSIGNMENT_SELF_READ = 'volunteer.assignment.self.read';

export interface VolunteerListItem {
  volunteerId: string;
  displayName: string;
  status: string;
  activeAssignmentCount: number;
}

export interface AssignmentResponse {
  assignmentId: string;
  volunteerId: string;
  editionId: string;
  assignmentType: string;
  mealServiceId: string | null;
  stationId: string | null;
  startsAt: string | null;
  endsAt: string | null;
  assignedAt: string;
  assignedByUserId: string;
}

export interface OwnAssignmentItem {
  assignmentId: string;
  editionId: string;
  assignmentType: string;
  startsAt: string | null;
  endsAt: string | null;
  mealService: OwnAssignmentRow['mealService'];
  station: OwnAssignmentRow['station'];
}

@Injectable()
export class VolunteersService {
  constructor(private readonly repository: VolunteersRepository) {}

  async listVolunteers(input: { actor: Actor; query: ListVolunteersQuery }): Promise<{ data: VolunteerListItem[]; page: Page }> {
    if (!hasEditionPermission(input.actor, VOLUNTEER_MANAGE, input.query.editionId)) throw forbidden();
    const afterId = decodeCursor(input.query.cursor);
    const rows = await inTransaction(() =>
      this.repository.transaction((unit) => unit.listVolunteers(input.query.editionId, afterId, input.query.limit + 1)),
    );
    const { items, page } = paginate(rows, input.query.limit, (row) => row.id);
    return {
      data: items.map((row) => ({
        volunteerId: row.id,
        displayName: row.displayName,
        status: row.status,
        activeAssignmentCount: row.activeAssignmentCount,
      })),
      page,
    };
  }

  async createAssignment(input: {
    actor: Actor;
    volunteerId: string;
    body: CreateAssignmentBody;
    requestId: string;
  }): Promise<AssignmentResponse> {
    if (!hasEditionPermission(input.actor, ASSIGNMENT_MANAGE, input.body.editionId)) throw forbidden();
    return inTransaction(() =>
      this.repository.transaction(async (unit) => {
        const volunteer = await unit.findVolunteerInEdition(input.volunteerId, input.body.editionId);
        if (!volunteer) {
          throw new ApiProblem(404, 'NOT_FOUND', 'Not found', 'This volunteer is not on the team for this edition.');
        }
        if (volunteer.status !== 'active') {
          throw new ApiProblem(422, 'DOMAIN_RULE_VIOLATION', 'Volunteer inactive', 'This volunteer account is not active.');
        }
        if (volunteer.userId === input.actor.userId) {
          throw new ApiProblem(422, 'DOMAIN_RULE_VIOLATION', 'Self assignment', 'You cannot assign scanner tasks to yourself.');
        }

        const mealServiceId = input.body.mealServiceId?.toLowerCase() ?? null;
        const stationId = input.body.stationId?.toLowerCase() ?? null;
        if (input.body.assignmentType === 'food_distribution') {
          const service = await unit.findMealService(mealServiceId!);
          if (!service || service.editionId !== input.body.editionId) {
            throw new ApiProblem(404, 'NOT_FOUND', 'Not found', 'This meal service was not found in the edition.');
          }
          if (service.status === 'closed' || service.status === 'cancelled') {
            throw new ApiProblem(422, 'DOMAIN_RULE_VIOLATION', 'Service ended', `This meal service is ${service.status}.`);
          }
          const station = await unit.findStation(stationId!);
          if (!station || station.mealServiceId !== service.id) {
            throw new ApiProblem(422, 'DOMAIN_RULE_VIOLATION', 'Wrong station', 'The station must belong to this meal service.');
          }
          if (station.status !== 'active') {
            throw new ApiProblem(422, 'DOMAIN_RULE_VIOLATION', 'Station disabled', 'This station is disabled.');
          }
        }

        const assignment = {
          volunteerId: volunteer.id,
          editionId: input.body.editionId.toLowerCase(),
          assignmentType: input.body.assignmentType,
          mealServiceId,
          stationId,
          startsAt: input.body.startsAt ?? null,
          endsAt: input.body.endsAt ?? null,
          assignedByUserId: input.actor.userId,
        };
        if (await unit.hasActiveDuplicate(assignment)) {
          throw new ApiProblem(409, 'ASSIGNMENT_CONFLICT', 'Already assigned', 'This volunteer already has this assignment.');
        }
        const row = await unit.insertAssignment(assignment);
        await unit.audit.insert({
          actorUserId: input.actor.userId,
          actorRoleKey: actingRoleKey(input.actor, ASSIGNMENT_MANAGE),
          action: 'volunteer_assignment.created',
          resourceType: 'volunteer_assignment',
          resourceId: row.id,
          editionId: row.editionId,
          requestId: input.requestId,
          changeSummary: {
            volunteerId: row.volunteerId,
            assignmentType: row.assignmentType,
            mealServiceId: row.mealServiceId,
            stationId: row.stationId,
          },
        });
        return toAssignment(row);
      }),
    );
  }

  async listOwnAssignments(input: { actor: Actor; query: OwnAssignmentsQuery }): Promise<{ data: OwnAssignmentItem[]; page: Page }> {
    if (!input.actor.permissions.has(ASSIGNMENT_SELF_READ)) throw forbidden();
    const afterId = decodeCursor(input.query.cursor);
    const rows = await inTransaction(() =>
      this.repository.transaction(async (unit) => {
        const volunteerId = await unit.findProfileIdByUser(input.actor.userId);
        if (!volunteerId) {
          throw new ApiProblem(403, 'VOLUNTEER_PROFILE_REQUIRED', 'Volunteer profile required', 'Accept a volunteer invitation first.');
        }
        return unit.listOwnAssignments(volunteerId, input.query.editionId?.toLowerCase() ?? null, afterId, input.query.limit + 1);
      }),
    );
    const { items, page } = paginate(rows, input.query.limit, (row) => row.id);
    return {
      data: items.map((row) => ({
        assignmentId: row.id,
        editionId: row.editionId,
        assignmentType: row.assignmentType,
        startsAt: row.startsAt ? row.startsAt.toISOString() : null,
        endsAt: row.endsAt ? row.endsAt.toISOString() : null,
        mealService: row.mealService,
        station: row.station,
      })),
      page,
    };
  }
}

function toAssignment(row: AssignmentRow): AssignmentResponse {
  return {
    assignmentId: row.id,
    volunteerId: row.volunteerId,
    editionId: row.editionId,
    assignmentType: row.assignmentType,
    mealServiceId: row.mealServiceId,
    stationId: row.stationId,
    startsAt: row.startsAt ? row.startsAt.toISOString() : null,
    endsAt: row.endsAt ? row.endsAt.toISOString() : null,
    assignedAt: row.assignedAt.toISOString(),
    assignedByUserId: row.assignedByUserId,
  };
}
