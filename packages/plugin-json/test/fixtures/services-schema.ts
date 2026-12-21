export const SERVICES_WORKBENCH_SCHEMA_URI =
  'typetree://schemas/services-workbench.schema.json' as const;

export const SERVICES_WORKBENCH_SCHEMA: Record<string, unknown> = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  $id: SERVICES_WORKBENCH_SCHEMA_URI,
  type: 'object',
  required: ['name', 'version', 'services'],
  properties: {
    name: {
      type: 'string',
      minLength: 1,
      description: 'Workspace display name',
    },
    version: {
      type: 'string',
      pattern: '^\\d+\\.\\d+\\.\\d+(?:-[0-9A-Za-z.-]+)?$',
      description: 'Semantic version',
    },
    theme: {
      type: 'string',
      enum: ['dark', 'light', 'system'],
      default: 'dark',
      description: 'Workbench theme mode',
      'x-typetree': { widget: 'enum' },
    },
    accentColor: {
      type: 'string',
      format: 'color',
      default: '#4f9cf9',
      description: 'Primary accent color',
      'x-typetree': { widget: 'color' },
    },
    updatedAt: {
      type: 'string',
      format: 'date-time',
      description: 'Last updated timestamp',
      'x-typetree': { widget: 'date-time' },
    },
    homepage: {
      type: 'string',
      format: 'uri',
      description: 'Project homepage URL',
      'x-typetree': { widget: 'url' },
    },
    notes: {
      type: 'string',
      description: 'Operational notes',
      'x-typetree': { widget: 'multiline' },
    },
    services: {
      type: 'array',
      description: 'Deployed services table',
      'x-typetree': {
        view: 'table',
        columns: ['id', 'service', 'status', 'latencyMs', 'tier'],
      },
      items: { $ref: '#/$defs/ServiceEntry' },
    },
    deployment: {
      description: 'Deployment rollout strategy',
      oneOf: [
        {
          title: 'RollingDeployment',
          description: 'Gradual rolling instance replacement',
          type: 'object',
          required: ['strategy', 'maxSurge'],
          additionalProperties: false,
          properties: {
            strategy: {
              type: 'string',
              const: 'rolling',
            },
            maxSurge: {
              type: 'integer',
              minimum: 0,
              maximum: 100,
              default: 25,
              description: 'Maximum surge percentage during rollout',
            },
          },
        },
        {
          title: 'CanaryDeployment',
          description: 'Progressive traffic-splitting canary rollout',
          type: 'object',
          required: ['strategy', 'trafficPercent'],
          additionalProperties: false,
          properties: {
            strategy: {
              type: 'string',
              const: 'canary',
            },
            trafficPercent: {
              type: 'integer',
              minimum: 0,
              maximum: 100,
              default: 10,
              description: 'Percentage of traffic routed to canary',
              'x-typetree': { widget: 'slider' },
            },
          },
        },
      ],
    },
  },
  $defs: {
    ServiceEntry: {
      type: 'object',
      required: ['id', 'service', 'status', 'latencyMs', 'tier'],
      properties: {
        id: {
          type: 'string',
          minLength: 1,
        },
        service: {
          type: 'string',
          minLength: 1,
        },
        status: {
          type: 'string',
          enum: ['healthy', 'degraded', 'down', 'maintenance'],
          default: 'healthy',
          'x-typetree': { widget: 'enum' },
        },
        latencyMs: {
          type: 'number',
          minimum: 0,
          default: 12,
        },
        tier: {
          type: 'string',
          enum: ['edge', 'core', 'batch'],
          default: 'core',
          'x-typetree': { widget: 'enum' },
        },
        endpoint: {
          type: 'string',
          format: 'uri',
          'x-typetree': { widget: 'url' },
        },
        owner: {
          type: 'string',
          format: 'email',
        },
        lastCheck: {
          type: 'string',
          format: 'date-time',
          'x-typetree': { widget: 'date-time' },
        },
      },
    },
  },
};
