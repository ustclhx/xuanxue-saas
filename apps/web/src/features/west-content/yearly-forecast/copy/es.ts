import type { YearlyForecastCopy } from './types.ts'

export const COPY: YearlyForecastCopy = {
  seo: {
    title: 'Horóscopo 2027: tus predicciones y año personal gratis',
    description:
      'Predicciones 2027 gratis con tu fecha de nacimiento: tu año personal y el tono de cada mes; con hora y lugar, en qué áreas de tu carta caen los tránsitos clave y Mercurio retrógrado.',
  },
  crumb: 'Horóscopo 2027',
  h1: 'Horóscopo 2027: tus predicciones para el año',
  intro:
    'Escribe tu fecha de nacimiento para ver tu año personal 2027 y el ritmo de los doce meses. Si añades la hora y el lugar de nacimiento, verás también en qué áreas de tu carta caen los grandes tránsitos y Mercurio retrógrado en 2027.',
  form: {
    label: 'Predicciones 2027',
    date: 'Fecha de nacimiento',
    time: 'Hora de nacimiento (opcional, 24 h)',
    place: 'Lugar de nacimiento (opcional)',
    placePlaceholder: 'Empieza a escribir una ciudad',
    placeClear: 'Borrar lugar',
    placeTypeMore: 'Escribe al menos dos letras y elige tu ciudad o la ciudad grande más cercana.',
    placeNone: 'No hay coincidencias. Prueba con la ciudad grande más cercana.',
    placeLoading: 'Buscando lugares…',
    placeFailed: 'No se pudieron cargar los lugares. Revisa tu conexión y vuelve a intentarlo.',
    optionalHint:
      'Con la fecha basta para tu año y tus meses personales. Añade la hora y el lugar para ver también tus tránsitos de 2027.',
    errors: {
      date: 'Escribe una fecha de nacimiento válida.',
      dateRange: 'Escribe una fecha entre 1900 y hoy.',
      time: 'Escribe una hora en formato de 24 horas (0–23 y 0–59) o deja ambas casillas en blanco.',
    },
    browserNote: 'Se calcula en tu navegador. No hace falta registrarse.',
    submit: 'Ver mi pronóstico 2027',
  },
  result: {
    yearTitle: 'Tu año personal {year}',
    yearRing: 'Año personal {value}',
    yearRingMaster: 'Año personal {master}, leído como {value}',
    yearMasterNote:
      '{label} muestra ambos números: {master} es un número maestro que algunos numerólogos leen aparte, pero este pronóstico lo lee por su raíz de una cifra, año personal {value}.',
    yearTheme: 'Tema: {theme}',
    monthsTitle: 'Tu 2027 mes a mes',
    monthsLead:
      'Cada mes tiene su propio número de mes personal: léelo como el tono de ese mes dentro de tu año.',
    monthCell: '{month}: mes personal {value}, {keyword}',
    monthCellMaster: '{month}: mes personal {master} (leído como {value}), {keyword}',
    monthsMasterNote:
      'Los meses marcados como 11/2 o 22/4 muestran un número maestro junto a la raíz de una cifra usada para su palabra clave.',
    skyTitle: 'Planetas en tu carta en 2027',
    skyLead:
      'Por dónde se mueven Júpiter, Saturno, Urano, Neptuno y Plutón en 2027 y qué casas de tu carta natal recorren. Cada casa se asocia tradicionalmente con un área de la vida, como el hogar, el trabajo o las relaciones.',
    skyCols: ['Planeta', 'Signo', 'Fechas', 'Casas de tu carta'],
    allYear: 'Todo el año',
    fromDate: 'Desde el {date}',
    untilDate: 'Hasta el {date}',
    dateRange: 'Del {from} al {to}',
    backByRetrograde: '(regresa en fase retrógrada)',
    retroTitle: 'Mercurio retrógrado en tu carta',
    retroLead:
      'Los tres periodos de Mercurio retrógrado de 2027, los signos que Mercurio parece recorrer hacia atrás y las casas de tu carta donde empieza y termina cada uno.',
    retroCols: ['Fechas', 'Signos', 'Casas (inicio → fin)'],
    skyNote:
      'Las fechas se muestran en la zona horaria de tu dispositivo. Las casas usan el sistema Placidus.',
    skyNoteHighLatitude:
      'Las fechas se muestran en la zona horaria de tu dispositivo. Para lugares de nacimiento por encima de los 66° de latitud, se usan casas de signos enteros en lugar de Placidus.',
    skyNeedsBirth:
      'Añade tu hora y tu lugar de nacimiento arriba y vuelve a calcular para ver qué áreas (casas) de tu carta recorren Júpiter, Saturno y los planetas exteriores en 2027, y dónde cae Mercurio retrógrado.',
    engineFailed: 'No se pudo cargar el cálculo. Revisa tu conexión y vuelve a intentarlo.',
    loading: 'Calculando…',
    unlockLead:
      '¿Quieres ir más a fondo? La lectura completa de numerología analiza tus números principales, incluido tu número de vida, y cómo se combinan con tu año personal.',
    unlockLeadAnnual:
      'Tu informe 2027 desarrolla el año por grandes temas y mes a mes, con los periodos de Mercurio retrógrado, y suma las casas de tus tránsitos si incluyes tu hora y lugar de nacimiento.',
  },
  article: {
    title: 'Cómo se calcula tu pronóstico de 2027',
    sections: [
      {
        heading: 'Tu año personal 2027',
        body: 'En numerología, el año personal sale del mes y el día de tu nacimiento y del año del calendario. Cada parte se reduce a una cifra, se suman las tres y se vuelve a reducir. El resultado indica en qué punto de un ciclo de nueve años cae 2027 para ti. Va del 1 al 9: el 1 se asocia tradicionalmente con los comienzos, el 5 con los cambios y el 9 con los cierres. Si la suma da 11, 22 o 33, es un número maestro: se muestra junto a su raíz de una cifra (por ejemplo, 22/4) y se lee por esa raíz.\n\nEl año de nacimiento no cuenta, así que quienes cumplen años el mismo día comparten el mismo año personal. En este sitio, el año personal va del 1 de enero al 31 de diciembre.',
      },
      {
        heading: 'Los meses personales: el pulso del año',
        body: 'Cada mes suma su número a tu año personal, de modo que los doce meses de 2027 avanzan por el ciclo de uno en uno. Según la lectura tradicional, un mes personal 1 dentro de un año tranquilo suele asociarse con empezar algo pequeño, y un mes personal 9, con cerrar pendientes y hacer espacio.\n\nLos doce números sirven para planificar y reflexionar; no anuncian hechos concretos.',
      },
      {
        heading: 'El cielo de 2027 en pocas palabras',
        body: 'Saturno y Neptuno pasan todo 2027 en Aries, Urano está en Géminis y Plutón en Acuario. Júpiter empieza el año en Leo y entra en Virgo a finales de julio. Mercurio se pone retrógrado tres veces: de febrero a principios de marzo, de junio a principios de julio y durante casi todo octubre.\n\nQué áreas de la vida destacan estos tránsitos según la astrología depende de dónde caigan en tu carta natal. Con tu hora y lugar de nacimiento, las casas que recorren muestran con qué áreas de la vida se relaciona cada uno según la tradición.',
      },
      {
        heading: 'Para qué sirven la hora y el lugar',
        body: 'Tu año y tus meses personales solo necesitan la fecha de nacimiento, pero las casas astrológicas dependen de la hora y el lugar exactos, porque el horizonte recorre las doce casas en un día. Sin esos datos, esta página muestra solo tus números de numerología, y esa parte está completa aunque no sepas tu hora.',
      },
    ],
  },
  faq: [
    {
      q: '¿Cuál es mi año personal en 2027?',
      a: 'Reduce a una cifra tu mes de nacimiento, tu día de nacimiento y 2027 (2 + 0 + 2 + 7 = 11, y 1 + 1 = 2), súmalos y vuelve a reducir. Escribe tu fecha de nacimiento arriba para obtener tu número al instante.',
    },
    {
      q: '¿Necesito saber mi hora de nacimiento?',
      a: 'No. El año personal y los meses personales solo necesitan tu fecha de nacimiento. La hora y el lugar son opcionales y hacen falta los dos para calcular las casas de tus tránsitos de 2027.',
    },
    {
      q: '¿Cuándo está Mercurio retrógrado en 2027?',
      a: 'Tres veces: aproximadamente del 9 de febrero al 3 de marzo, del 10 de junio al 4 de julio y del 7 al 28 de octubre (las fechas pueden variar un día según tu zona horaria).',
    },
    {
      q: '¿Este horóscopo predice lo que va a pasar?',
      a: 'No. La numerología y la astrología describen temas tradicionales para reflexionar y planificar. No predicen hechos concretos ni sustituyen el consejo médico, legal o financiero.',
    },
  ],
  linksTitle: 'Herramientas relacionadas',
  sample: {
    show: 'Ver un informe de ejemplo completo',
    hide: 'Ocultar el informe de ejemplo',
    title: 'Informe 2027 de ejemplo',
    notice:
      'Este ejemplo se generó con datos de nacimiento ficticios (15 de mayo de 1990, 10:30, Lisboa) y luego se revisó y corrigió según los datos de la carta natal. No es tu informe: el tuyo se genera con tus propios datos.',
    loading: 'Cargando el ejemplo…',
    failed: 'No se pudo cargar el ejemplo. Inténtalo más tarde.',
  },
  attribution: {
    before: 'Nombres de lugares y coordenadas de ',
    middle: ', con licencia ',
    after: '.',
  },
}
