const { z } = require('zod');

const createUserSchema = {
  body: z.object({
    first_name: z.string().min(1, 'First name is required'),
    last_name: z.string().min(1, 'Last name is required'),
    email: z.string().email('Valid email is required'),
    password: z.string().min(6, 'Password must be at least 6 characters'),
    role: z.enum(['ADMIN', 'MANAGER', 'EMPLOYEE']),
    department_id: z.string().uuid().nullable().optional(),
  }),
};

const updateUserSchema = {
  body: z.object({
    first_name: z.string().min(1).optional(),
    last_name: z.string().min(1).optional(),
    email: z.string().email().optional(),
    password: z.string().min(6).optional(),
    role: z.enum(['ADMIN', 'MANAGER', 'EMPLOYEE']).optional(),
    department_id: z.string().uuid().nullable().optional(),
    is_active: z.boolean().optional(),
  }),
};

const resetPasswordSchema = {
  body: z.object({
    new_password: z.string().min(6, 'Password must be at least 6 characters'),
  }),
};

const setManagerTeamSchema = {
  body: z.object({
    employee_ids: z.array(z.string().uuid()),
  }),
};

// A department name with no letters in it is not a name. Trimmed here, so a
// name typed as "  Finance  " is stored and compared as "Finance".
const departmentName = (message) =>
  z.string().trim().min(2, message).max(100, 'Department name must be 100 characters or fewer');

const createDepartmentSchema = {
  body: z.object({
    name: departmentName('Department name is required'),
    description: z.string().max(1000, 'Description must be 1000 characters or fewer').nullable().optional(),
  }),
};

// Only these three fields may ever be written by an update. Anything else in
// the request body is dropped rather than passed to the database.
const updateDepartmentSchema = {
  body: z.object({
    name: departmentName('Department name must be at least 2 characters').optional(),
    description: z.string().max(1000, 'Description must be 1000 characters or fewer').nullable().optional(),
    is_active: z.boolean().optional(),
  }).strict(),
};

module.exports = {
  createUserSchema,
  updateUserSchema,
  resetPasswordSchema,
  setManagerTeamSchema,
  createDepartmentSchema,
  updateDepartmentSchema,
};
