(() => {
  'use strict';

  /**
   * Dictionary of every visible string. Keys are flat so that a missing entry is
   * easy to spot: the English table is the fallback, the key itself is the last resort.
   */
  const DICT = {
    ru: {
      'app.title': 'Задачи',
      'app.subtitle': 'Поиск, фильтры и полный CRUD. Данные лежат на диске и переживают перезапуск.',
      'skip.link': 'Перейти к списку задач',

      'btn.refresh': 'Обновить',
      'btn.theme': 'Тема: {mode}',
      'btn.theme.auto': 'авто',
      'btn.theme.light': 'светлая',
      'btn.theme.dark': 'тёмная',
      'btn.theme.aria': 'Переключить тему оформления. Сейчас: {mode}',
      'btn.popOut': 'Отдельное окно',
      'btn.popBack': 'Вернуть в панель',
      'btn.popOut.aria': 'Открыть доску в отдельном окне',
      'btn.popBack.aria': 'Вернуть доску в панель',
      'btn.newTask': 'Новая задача',
      'btn.undo': 'Отменить',
      'btn.undo.aria': 'Отменить последнее изменение',
      'btn.lang': '{code}',
      'btn.lang.aria': 'Сменить язык интерфейса. Сейчас: {name}',
      'btn.help': 'Клавиши',
      'btn.help.aria': 'Показать горячие клавиши',
      'btn.close': 'Закрыть',

      'kpi.total': 'Всего задач',
      'kpi.active': 'В работе',
      'kpi.done': 'Готово',
      'kpi.todo': 'К выполнению',
      'kpi.overdue': 'Просрочено: {count}',
      'kpi.overdue.none': 'Просроченных нет',
      'kpi.share': 'Доля готовых: {percent}%',
      'kpi.share.empty': '—',

      'chart.status.title': 'По статусам',
      'summary.status': '{status}: {count}',
      'summary.overdue': 'Просроченные: {count}',
      'summary.filter': 'Показать только «{name}»',
      'summary.filter.overdue': 'Показать только просроченные',
      'chart.status.empty': 'Пока нет задач',
      'chart.activity.title': 'Активность за 14 дней',
      'chart.activity.hint': 'Сколько задач менялось в каждый день',
      'chart.activity.empty': 'Пока нет изменений',
      'chart.day': '{count} в этот день',

      'panel.title': 'Поиск и фильтры',
      'field.search': 'Поиск',
      'field.search.placeholder': 'Название, заметка или тег',
      'field.status': 'Статус',
      'field.priority': 'Приоритет',
      'field.sort': 'Сортировка',
      'field.tag': 'Тег',
      'field.tags': 'Теги',
      'field.tags.placeholder': 'через запятую',
      'field.due': 'Срок',
      'field.title': 'Название',
      'field.note': 'Заметка',
      'field.subtasks': 'Подзадачи',
      'field.subtask.add': 'Добавить пункт',
      'field.subtask.placeholder': 'Что нужно сделать',

      'status.all': 'Все',
      'status.todo': 'К выполнению',
      'status.in_progress': 'В работе',
      'status.done': 'Готово',

      'priority.all': 'Любой приоритет',
      'priority.high': 'Высокий',
      'priority.medium': 'Средний',
      'priority.low': 'Низкий',

      'sort.due': 'По сроку',
      'sort.priority': 'По приоритету',
      'sort.created': 'По дате добавления',
      'sort.title': 'По названию',
      'sort.manual': 'Вручную',

      'toggle.hideDone': 'Скрыть готовые',
      'quick.label': 'Быстрый выбор',
      'quick.none': 'Все сроки',
      'group.overdue': 'Просроченные',
      'group.today': 'Сегодня',
      'group.tomorrow': 'Завтра',
      'group.week': 'На неделе',
      'group.later': 'Позже',
      'group.none': 'Без срока',
      'group.done': 'Готово',
      'quick.overdue': 'Просроченные',
      'quick.today': 'На сегодня',
      'quick.week': 'На неделе',
      'tags.label': 'Теги',
      'tags.all': 'Все теги',

      'list.title': 'Список задач',
      'list.count': 'Показано {shown} из {total}',
      'list.loading': 'Загрузка…',
      'list.drag.hint': 'Перетащите карточку, чтобы задать свой порядок',

      'error.load': 'Не удалось загрузить задачи.',
      'error.generic': 'Что-то пошло не так.',
      'btn.retry': 'Повторить',

      'empty.noTasks.title': 'Задач пока нет',
      'empty.noTasks.text': 'Создайте первую задачу — она сохранится на диске.',
      'empty.noTasks.action': 'Добавить задачу',
      'empty.noMatch.title': 'Ничего не найдено',
      'empty.noMatch.text': 'Под текущие фильтры не подошла ни одна задача.',
      'empty.noMatch.action': 'Сбросить фильтры',

      'dialog.new.title': 'Новая задача',
      'dialog.edit.title': 'Изменить задачу',
      'dialog.delete.title': 'Удалить задачу?',
      'dialog.delete.text': 'Задача «{title}» будет удалена безвозвратно.',
      'dialog.keys.title': 'Горячие клавиши',
      'dialog.due.hint': 'Распознан срок: {date}',
      'btn.cancel': 'Отмена',
      'btn.save': 'Сохранить',
      'btn.create': 'Создать',
      'btn.delete': 'Удалить',

      'error.title.required': 'Введите название задачи.',
      'error.tags.tooMany': 'Не больше {count} тегов.',
      'error.subtasks.tooMany': 'Не больше {count} подзадач.',

      'task.edit': 'Изменить',
      'task.delete': 'Удалить',
      'task.pin': 'Закрепить',
      'task.unpin': 'Открепить',
      'task.priority': 'Приоритет: {priority}',
      'task.due': 'Срок: {date}',
      'task.due.overdue': 'Просрочено на {count} {unit}',
      'task.due.today': 'Срок сегодня',
      'task.due.tomorrow': 'Срок завтра',
      'task.subtasks': 'Подзадачи: {done} из {total}',
      'task.select': 'Выбрать задачу: {title}',
      'task.selected': 'Задача выбрана: {title}',
      'task.move': 'Переместить задачу: {title}',

      'bulk.title': 'Выбрано: {count}',
      'bulk.todo': 'В работу',
      'bulk.active': 'В работу',
      'bulk.done': 'Готово',
      'bulk.high': 'Высокий приоритет',
      'bulk.low': 'Низкий приоритет',
      'bulk.delete': 'Удалить',
      'bulk.clear': 'Снять выделение',
      'bulk.all': 'Выделить все',
      'bulk.done.label': 'Отметить выполненными',
      'bulk.todo.label': 'Вернуть в к выполнению',
      'bulk.active.label': 'Перевести в работу',
      'bulk.priority.label': 'Выставить высокий приоритет',

      'toast.created': 'Задача создана.',
      'toast.updated': 'Задача обновлена.',
      'toast.deleted': 'Задача удалена.',
      'toast.restored': 'Задача возвращена.',
      'toast.done': 'Задача отмечена как готовая.',
      'toast.undone': 'Задача возвращена в работу.',
      'toast.bulk': 'Обновлено задач: {count}.',
      'toast.bulkDeleted': 'Удалено задач: {count}.',
      'toast.undoDone': 'Изменение отменено.',
      'toast.undoNothing': 'Нечего отменять.',
      'toast.undo': 'Отменить',
      'toast.error': 'Не удалось выполнить действие.',
      'toast.window.inline': 'Доска уже в панели — сначала вынеси её в окно.',
      'toast.window.denied': 'Эту доску нельзя переключить здесь.',
      'toast.window.failed': 'Не удалось изменить режим окна.',
      'toast.reordered': 'Порядок сохранён.',
      'toast.pinned': 'Задача закреплена.',
      'toast.unpinned': 'Задача откреплена.',
      'toast.archived': 'Задача в архиве.',
      'toast.unarchived': 'Задача возвращена из архива.',
      'toast.repeated': 'Создано следующее повторение.',
      'toast.agentAdded': 'Агент добавил задачу: {title}.',
      'toast.agentUpdated': 'Агент обновил задачу: {title}.',
      'toast.runStarted': 'Агент взял задачу в работу.',
      'toast.runStopped': 'Агент остановлен.',
      'toast.runFailed': 'Агент не смог начать работу.',
      'toast.toChat': 'Задача добавлена в поле ввода чата.',
      'toast.toChatCancelled': 'Добавление в чат отменено.',
      'toast.toChatUnavailable': 'Эта сборка MiniMax Code не умеет передавать задачу в чат.',

      'btn.run': 'Выполнить',
      'btn.stop': 'Остановить',
      'btn.run.aria': 'Выполнить задачу агентом: {title}',
      'btn.stop.aria': 'Остановить агента',
      'btn.toChat': 'Передать в чат',
      'btn.toChat.aria': 'Передать задачу в чат: {title}',

      'chat.prompt': 'Возьми с доски задачу «{title}» и выполни её.',
      'chat.prompt.note': 'Заметка: {note}',
      'chat.prompt.due': 'Срок: {date}',
      'chat.prompt.tail': 'Когда закончишь, отметь задачу на доске.',

      'worklog.title': 'Журнал агента',
      'worklog.count': 'Журнал агента ({count})',
      'worklog.run.start': 'Агент начал работу над задачей.',
      'worklog.run.finish': 'Агент закончил работу.',
      'worklog.run.stop': 'Агент остановлен.',
      'worklog.tool': 'Инструмент: {name}',
      'worklog.ask': 'Агент ждёт разрешения: {name}',
      'worklog.ask.empty': 'Агент задал вопрос.',
      'worklog.allow': 'Разрешить',
      'worklog.deny': 'Отклонить',
      'worklog.live': 'Агент пишет…',
      'worklog.empty': 'Агент ещё не работал над задачей.',

      'view.label': 'Вид',
      'view.active': 'Активные',
      'view.archived': 'Архив',
      'view.archived.count': 'В архиве: {count}',

      'toggle.compact': 'Плотно',
      'toggle.wide': 'Широко',

      'repeat.label': 'Повтор',
      'repeat.none': 'Не повторять',
      'repeat.daily': 'Каждый день',
      'repeat.weekdays': 'Каждый будний день',
      'repeat.weekly': 'Каждую неделю',
      'repeat.monthly': 'Каждый месяц',
      'repeat.yearly': 'Каждый год',
      'repeat.badge': 'повтор',
      'repeat.hint': 'Следующее повторение: {date}',

      'task.archive': 'В архив',
      'task.restore': 'Вернуть из архива',
      'task.repeat': 'Повтор: {rule}',
      'task.startsNow': 'Отметить «делать сейчас»',

      'flag.now': 'делать сейчас',
      'group.now': 'Сейчас',
      'quick.now': 'Сейчас',
      'field.startsNow': 'Начинать сейчас',
      'field.startsNow.hint': 'Срок есть, а делать надо прямо сейчас.',

      'folders.label': 'Папки',
      'folders.none': 'Без папки',
      'folders.create': 'Создать папку',
      'folders.created': 'Папка «{name}» создана.',
      'folders.removed': 'Папка «{name}» удалена, задачи остались на доске.',
      'folders.remove': 'Удалить папку',
      'folders.placeholder': 'название папки',
      'field.folder': 'Папка',

      'empty.archive.title': 'В архиве пусто',
      'empty.archive.text': 'Архивированные задачи появятся здесь.',

      'palette.label': 'Команды',
      'palette.placeholder': 'Введите команду…',
      'palette.empty': 'Ничего не найдено',
      'palette.hint': '↑ ↓ — выбрать, Enter — выполнить, Esc — закрыть',
      'palette.group.actions': 'Действия',
      'palette.group.filter': 'Фильтры',
      'palette.group.sort': 'Сортировка',
      'palette.group.view': 'Вид',
      'palette.theme': 'Сменить тему',
      'palette.locale': 'Сменить язык',
      'palette.compact': 'Плотный режим',
      'palette.wide': 'Широкая раскладка',
      'palette.groupBy': 'Группировать по сроку',

      'keys.palette': 'Палитра команд',
      'toast.recoveredBackup': 'Файл задач был повреждён — доска восстановлена из резервной копии.',
      'toast.recoveredEmpty': 'Файл задач был повреждён — исходный файл сохранён, доска пуста.',

      'keys.title': 'Горячие клавиши',
      'keys.new': 'Новая задача',
      'keys.search': 'Поиск',
      'keys.theme': 'Сменить тему',
      'keys.status': 'Фильтр по статусу',
      'keys.undo': 'Отменить изменение',
      'keys.escape': 'Закрыть / отменить',
      'keys.select': 'Выделить задачу',
      'keys.help': 'Эта подсказка',

      'locale.ru': 'Русский',
      'locale.en': 'English',

      'unit.day': 'день',
      'unit.days': 'дня',
      'unit.plural': '{count} дн.',
    },
    en: {
      'app.title': 'Tasks',
      'app.subtitle': 'Search, filters and full CRUD. The data lives on disk and survives restarts.',
      'skip.link': 'Skip to the task list',

      'btn.refresh': 'Refresh',
      'btn.theme': 'Theme: {mode}',
      'btn.theme.auto': 'auto',
      'btn.theme.light': 'light',
      'btn.theme.dark': 'dark',
      'btn.theme.aria': 'Switch the colour theme. Current: {mode}',
      'btn.popOut': 'Pop out',
      'btn.popBack': 'Back to panel',
      'btn.popOut.aria': 'Open the board in its own window',
      'btn.popBack.aria': 'Bring the board back to the panel',
      'btn.newTask': 'New task',
      'btn.undo': 'Undo',
      'btn.undo.aria': 'Undo the last change',
      'btn.lang': '{code}',
      'btn.lang.aria': 'Switch the interface language. Current: {name}',
      'btn.help': 'Shortcuts',
      'btn.help.aria': 'Show the keyboard shortcuts',
      'btn.close': 'Close',

      'kpi.total': 'Total tasks',
      'kpi.active': 'In progress',
      'kpi.done': 'Done',
      'kpi.todo': 'To do',
      'kpi.overdue': '{count} overdue',
      'kpi.overdue.none': 'Nothing overdue',
      'kpi.share': 'Done: {percent}%',
      'kpi.share.empty': '—',

      'chart.status.title': 'By status',
      'summary.status': '{status}: {count}',
      'summary.overdue': 'Overdue: {count}',
      'summary.filter': 'Show only “{name}”',
      'summary.filter.overdue': 'Show only overdue tasks',
      'chart.status.empty': 'No tasks yet',
      'chart.activity.title': 'Activity over 14 days',
      'chart.activity.hint': 'How many tasks changed each day',
      'chart.activity.empty': 'No changes yet',
      'chart.day': '{count} on this day',

      'panel.title': 'Search and filters',
      'field.search': 'Search',
      'field.search.placeholder': 'Title, note or tag',
      'field.status': 'Status',
      'field.priority': 'Priority',
      'field.sort': 'Sort',
      'field.tag': 'Tag',
      'field.tags': 'Tags',
      'field.tags.placeholder': 'comma separated',
      'field.due': 'Due',
      'field.title': 'Title',
      'field.note': 'Note',
      'field.subtasks': 'Subtasks',
      'field.subtask.add': 'Add a step',
      'field.subtask.placeholder': 'What needs to be done',

      'status.all': 'All',
      'status.todo': 'To do',
      'status.in_progress': 'In progress',
      'status.done': 'Done',

      'priority.all': 'Any priority',
      'priority.high': 'High',
      'priority.medium': 'Medium',
      'priority.low': 'Low',

      'sort.due': 'By due date',
      'sort.priority': 'By priority',
      'sort.created': 'By creation date',
      'sort.title': 'By title',
      'sort.manual': 'Manual',

      'toggle.hideDone': 'Hide finished',
      'quick.label': 'Quick filter',
      'quick.none': 'All due dates',
      'group.overdue': 'Overdue',
      'group.today': 'Today',
      'group.tomorrow': 'Tomorrow',
      'group.week': 'This week',
      'group.later': 'Later',
      'group.none': 'No due date',
      'group.done': 'Done',
      'quick.overdue': 'Overdue',
      'quick.today': 'Due today',
      'quick.week': 'Due this week',
      'tags.label': 'Tags',
      'tags.all': 'All tags',

      'list.title': 'Task list',
      'list.count': 'Showing {shown} of {total}',
      'list.loading': 'Loading…',
      'list.drag.hint': 'Drag a card to set your own order',

      'error.load': 'Could not load the tasks.',
      'error.generic': 'Something went wrong.',
      'btn.retry': 'Retry',

      'empty.noTasks.title': 'No tasks yet',
      'empty.noTasks.text': 'Create the first task — it is saved on disk.',
      'empty.noTasks.action': 'Add a task',
      'empty.noMatch.title': 'Nothing found',
      'empty.noMatch.text': 'No task matches the current filters.',
      'empty.noMatch.action': 'Reset the filters',

      'dialog.new.title': 'New task',
      'dialog.edit.title': 'Edit task',
      'dialog.delete.title': 'Delete this task?',
      'dialog.delete.text': 'The task "{title}" will be deleted for good.',
      'dialog.keys.title': 'Keyboard shortcuts',
      'dialog.due.hint': 'Due date recognised: {date}',
      'btn.cancel': 'Cancel',
      'btn.save': 'Save',
      'btn.create': 'Create',
      'btn.delete': 'Delete',

      'error.title.required': 'Enter a task title.',
      'error.tags.tooMany': 'At most {count} tags.',
      'error.subtasks.tooMany': 'At most {count} subtasks.',

      'task.edit': 'Edit',
      'task.delete': 'Delete',
      'task.pin': 'Pin',
      'task.unpin': 'Unpin',
      'task.priority': 'Priority: {priority}',
      'task.due': 'Due: {date}',
      'task.due.overdue': '{count} {unit} overdue',
      'task.due.today': 'Due today',
      'task.due.tomorrow': 'Due tomorrow',
      'task.subtasks': 'Subtasks: {done} of {total}',
      'task.select': 'Select task: {title}',
      'task.selected': 'Task selected: {title}',
      'task.move': 'Move task: {title}',

      'bulk.title': '{count} selected',
      'bulk.todo': 'To do',
      'bulk.active': 'In progress',
      'bulk.done': 'Done',
      'bulk.high': 'High priority',
      'bulk.low': 'Low priority',
      'bulk.delete': 'Delete',
      'bulk.clear': 'Clear selection',
      'bulk.all': 'Select all',
      'bulk.done.label': 'Mark as done',
      'bulk.todo.label': 'Move back to to do',
      'bulk.active.label': 'Move to in progress',
      'bulk.priority.label': 'Set high priority',

      'toast.created': 'Task created.',
      'toast.updated': 'Task updated.',
      'toast.deleted': 'Task deleted.',
      'toast.restored': 'Task restored.',
      'toast.done': 'Task marked as done.',
      'toast.undone': 'Task moved back to to do.',
      'toast.bulk': 'Updated {count} tasks.',
      'toast.bulkDeleted': 'Deleted {count} tasks.',
      'toast.undoDone': 'Change undone.',
      'toast.undoNothing': 'Nothing to undo.',
      'toast.undo': 'Undo',
      'toast.error': 'The action could not be completed.',
      'toast.window.inline': 'The board is already in the panel — pop it out first.',
      'toast.window.denied': 'This board cannot be switched here.',
      'toast.window.failed': 'The window mode could not be changed.',
      'toast.reordered': 'Order saved.',
      'toast.pinned': 'Task pinned.',
      'toast.unpinned': 'Task unpinned.',
      'toast.archived': 'Task moved to the archive.',
      'toast.unarchived': 'Task restored from the archive.',
      'toast.repeated': 'The next occurrence was created.',
      'toast.agentAdded': 'The Agent added a task: {title}.',
      'toast.agentUpdated': 'The Agent updated a task: {title}.',
      'toast.runStarted': 'The Agent started working on the task.',
      'toast.runStopped': 'The Agent was stopped.',
      'toast.runFailed': 'The Agent could not start.',
      'toast.toChat': 'The task was added to the chat draft.',
      'toast.toChatCancelled': 'Adding it to the chat was cancelled.',
      'toast.toChatUnavailable': 'This build of MiniMax Code cannot hand a task to the chat.',

      'btn.run': 'Run',
      'btn.stop': 'Stop',
      'btn.run.aria': 'Let the Agent work on this task: {title}',
      'btn.stop.aria': 'Stop the Agent',
      'btn.toChat': 'Hand to the chat',
      'btn.toChat.aria': 'Hand this task to the chat: {title}',

      'chat.prompt': 'Take the task "{title}" from the board and complete it.',
      'chat.prompt.note': 'Note: {note}',
      'chat.prompt.due': 'Due: {date}',
      'chat.prompt.tail': 'When you are done, mark the task on the board.',

      'worklog.title': 'Agent worklog',
      'worklog.count': 'Agent worklog ({count})',
      'worklog.run.start': 'The Agent started working on the task.',
      'worklog.run.finish': 'The Agent finished.',
      'worklog.run.stop': 'The Agent was stopped.',
      'worklog.tool': 'Tool: {name}',
      'worklog.ask': 'The Agent waits for permission: {name}',
      'worklog.ask.empty': 'The Agent asked a question.',
      'worklog.allow': 'Allow',
      'worklog.deny': 'Deny',
      'worklog.live': 'The Agent is writing…',
      'worklog.empty': 'The Agent has not worked on this task yet.',

      'view.label': 'View',
      'view.active': 'Active',
      'view.archived': 'Archive',
      'view.archived.count': 'In the archive: {count}',

      'toggle.compact': 'Compact',
      'toggle.wide': 'Wide',

      'repeat.label': 'Repeat',
      'repeat.none': 'Does not repeat',
      'repeat.daily': 'Every day',
      'repeat.weekdays': 'Every weekday',
      'repeat.weekly': 'Every week',
      'repeat.monthly': 'Every month',
      'repeat.yearly': 'Every year',
      'repeat.badge': 'repeats',
      'repeat.hint': 'Next occurrence: {date}',

      'task.archive': 'Move to archive',
      'task.restore': 'Restore from archive',
      'task.repeat': 'Repeats: {rule}',
      'task.startsNow': 'Mark as "start now"',

      'flag.now': 'start now',
      'group.now': 'Now',
      'quick.now': 'Now',
      'field.startsNow': 'Start now',
      'field.startsNow.hint': 'There is a deadline, but the work starts right now.',

      'folders.label': 'Folders',
      'folders.none': 'No folder',
      'folders.create': 'New folder',
      'folders.created': 'Folder "{name}" created.',
      'folders.removed': 'Folder "{name}" removed, the tasks stay on the board.',
      'folders.remove': 'Delete the folder',
      'folders.placeholder': 'folder name',
      'field.folder': 'Folder',

      'empty.archive.title': 'The archive is empty',
      'empty.archive.text': 'Archived tasks show up here.',

      'palette.label': 'Commands',
      'palette.placeholder': 'Type a command…',
      'palette.empty': 'Nothing found',
      'palette.hint': '↑ ↓ to choose, Enter to run, Esc to close',
      'palette.group.actions': 'Actions',
      'palette.group.filter': 'Filters',
      'palette.group.sort': 'Sorting',
      'palette.group.view': 'View',
      'palette.theme': 'Switch theme',
      'palette.locale': 'Switch language',
      'palette.compact': 'Compact mode',
      'palette.wide': 'Wide layout',
      'palette.groupBy': 'Group by due date',

      'keys.palette': 'Command palette',
      'toast.recoveredBackup': 'The task file was damaged — the board was restored from the backup.',
      'toast.recoveredEmpty': 'The task file was damaged — the original file is kept and the board is empty.',

      'keys.title': 'Keyboard shortcuts',
      'keys.new': 'New task',
      'keys.search': 'Search',
      'keys.theme': 'Switch theme',
      'keys.status': 'Filter by status',
      'keys.undo': 'Undo the change',
      'keys.escape': 'Close / cancel',
      'keys.select': 'Select a task',
      'keys.help': 'This hint',

      'locale.ru': 'Russian',
      'locale.en': 'English',

      'unit.day': 'day',
      'unit.days': 'days',
      'unit.plural': '{count} d.',
    },
  };

  const LOCALE_KEY = 'task-board:locale';
  const LOCALES = ['ru', 'en'];
  /** @type {Set<(locale: string) => void>} */
  const listeners = new Set();
  let locale = 'ru';

  function fallback(key) {
    const table = DICT.en;
    return Object.prototype.hasOwnProperty.call(table, key) ? table[key] : key;
  }

  /**
   * @param {string} key
   * @param {Record<string, string | number>} [params]
   */
  function t(key, params) {
    const table = DICT[locale] || DICT.en;
    let text = Object.prototype.hasOwnProperty.call(table, key) ? table[key] : fallback(key);
    if (params) {
      for (const [name, value] of Object.entries(params)) {
        text = text.split(`{${name}}`).join(String(value));
      }
    }
    return text;
  }

  function readStored() {
    try {
      return window.localStorage.getItem(LOCALE_KEY);
    } catch {
      return null;
    }
  }

  function store(locale) {
    try {
      window.localStorage.setItem(LOCALE_KEY, locale);
    } catch {
      /* the choice is optional */
    }
  }

  function detect() {
    const stored = readStored();
    if (stored && LOCALES.includes(stored)) return stored;
    const languages = navigator.languages && navigator.languages.length ? navigator.languages : [navigator.language || ''];
    for (const language of languages) {
      const code = String(language).toLowerCase();
      if (LOCALES.includes(code.slice(0, 2))) return code.slice(0, 2);
    }
    return 'en';
  }

  /**
   * @param {string} next
   */
  function setLocale(next) {
    if (!LOCALES.includes(next) || next === locale) return;
    locale = next;
    store(locale);
    document.documentElement.lang = locale;
    for (const listener of listeners) listener(locale);
  }

  /**
   * @param {(locale: string) => void} listener
   */
  function onChange(listener) {
    listeners.add(listener);
    return () => listeners.delete(listener);
  }

  function localeCode() {
    return locale;
  }

  function localeName() {
    return t(`locale.${locale}`);
  }

  function nextLocale() {
    return locale === 'ru' ? 'en' : 'ru';
  }

  function formatDate(value) {
    if (!value) return '';
    const parts = value.split('-').map(Number);
    if (parts.length !== 3 || parts.some((part) => Number.isNaN(part))) return value;
    const date = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2]));
    return new Intl.DateTimeFormat(locale === 'ru' ? 'ru-RU' : 'en-US', {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
      timeZone: 'UTC',
    }).format(date);
  }

  function formatTime(date) {
    return new Intl.DateTimeFormat(locale === 'ru' ? 'ru-RU' : 'en-US', {
      hour: '2-digit',
      minute: '2-digit',
    }).format(date);
  }

  window.TaskBoardI18n = {
    t,
    setLocale,
    onChange,
    detect,
    getLocale: localeCode,
    getLocaleName: localeName,
    nextLocale,
    formatDate,
    formatTime,
    locales: LOCALES,
  };
})();
