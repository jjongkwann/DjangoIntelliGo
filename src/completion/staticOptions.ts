export const DJANGO_COMMAND_OPTIONS: Record<string, string[]> = {
  runserver: [
    '--noreload',
    '--nothreading',
    '--port',
  ],
  migrate: [
    '--database',
    '--fake',
    '--plan',
  ],
  makemigrations: [
    '--name',
    '--dry-run',
    '--merge',
  ],
};

