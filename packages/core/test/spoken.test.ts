/**
 * What a dictation says, as it's written (#811). Two tables: what changes, and (far longer) what must stay as it was said, to the
 * letter. A wrong change in somebody's message is worse than a price in words, so a new rule starts with its rows in the second.
 */
import { describe, expect, it } from 'vitest';
import { tidySpoken as tidyWhole } from '../src/spoken';

/** Its words alone. The last period has rows of its own, below. */
const tidySpoken = (text: string) => tidyWhole(text).text;
const rows = (text: string): string[] => text.trim().split('\n').map((line) => line.trim());
/** As it was said → as it's written. */
const pairs = (text: string): [string, string][] => rows(text).map((line) => line.split(' → ') as [string, string]);

const CHANGES: Record<string, [string, string][]> = {
  'the issue’s own': pairs(`
    Maybe Amazon dot com or Google dot com um or five dollars and ninety five cents → Maybe amazon.com or google.com or $5.95
  `),
  hesitations: pairs(`
    Um, actually, that is wrong → Actually, that is wrong
    Um the thing is that we need more time → The thing is that we need more time
    So um can you send that over to them when you get a chance → So can you send that over to them when you get a chance
    We need to um go over the budget before they get here → We need to go over the budget before they get here
    it was really um good and they liked it → it was really good and they liked it
    she was like um no and then um they left → she was like um no and then they left
    I'm um not sure about that one → I'm not sure about that one
    um I think we should go → I think we should go
    Um I think we should go → I think we should go
    um uh I think so → I think so
    um um um um I think so → I think so
    um uh um um uh um I think so → I think so
    We need to um um um um um go over the budget before they get here → We need to go over the budget before they get here
    I think that was it um um um um. → I think that was it.
    I think we should go there and uh. Um, we can see → I think we should go there and. We can see
    If you can, um, please send that over to them → If you can, please send that over to them
    I can, um, help them with that → I can help them with that
    If you can, um, send the deck → If you can, send the deck
    So if you can, um, send the deck → So if you can, send the deck
    If it is, um, let me know → If it is, let me know
    If you want it, um, let me know → If you want it, let me know
    As you know, um, the launch went well → As you know, the launch went well
    When you think, um, that would be great → When you think, that would be great
    If the, um, deck is done we can go → If the deck is done we can go
    If they, um, want that we can go → If they want that we can go
    If they left, I can, um, help them with that → If they left, I can help them with that
    They said "I know what you want" and, um, left → They said "I know what you want" and left
    It costs 10, um, or it did last week → It costs 10, or it did last week
    They said it was ten uh or maybe more → They said it was ten or maybe more
    um, um we should go → we should go
    um I am late → I am late
    um I guess so → I guess so
    um I’m late → I’m late
    um we should go → we should go
    um the second one → the second one
    um it broke → it broke
    um so what now → so what now
    um can you send it → can you send it
    um could you send it → could you send it
    Uh let's see → Let's see
    Yes. Um I think so → Yes. I think so
    Erm, I'm not sure about that → I'm not sure about that
    ummmm I think that's the one they want → I think that's the one they want
    um um I think that's it → I think that's it
    I think, um, we should go → I think we should go
    I, uh, don't know what to say → I don't know what to say
    I think, er, we should go → I think we should go
    Er, I think so → I think so
    Bring eggs, um, milk, and bread → Bring eggs, milk, and bread
    Yes, uh, that's the one → Yes, that's the one
    I think that's it, um. And then they left → I think that's it. And then they left
    I think that's it um. And then they left → I think that's it. And then they left
    That was it. Um, I think they left → That was it. I think they left
    uh can you hear me → can you hear me
    Uhh I don't think so honestly → I don't think so honestly
    uh yes → yes
    Uh, what? → What?
    I’ll be there at um seven → I’ll be there at seven
    We could um maybe go there and then uh come back → We could maybe go there and then come back
  `),
  'web addresses': pairs(`
    go to example dot com → go to example.com
    go to example dot com. Then log in → go to example.com. Then log in
    go to example dot com slash news → go to example.com/news
    visit example dot com slash pricing and tell me what you see → visit example.com/pricing and tell me what you see
    the code is on github dot com slash example slash repo → the code is on github.com/example/repo
    visit www dot example dot com → visit www.example.com
    my site is example dot co dot uk → my site is example.co.uk
    the domain is example dot dev → the domain is example.dev
    go to example dot dev → go to example.dev
    I found it on amazon dot com and it was cheap → I found it on amazon.com and it was cheap
    I got this from example dot com and it broke → I got this from example.com and it broke
    I went to harvard dot edu and it was slow → I went to harvard.edu and it was slow
    visit nasa dot gov → visit nasa.gov
    You can visit example dot org or call them → You can visit example.org or call them
    use Figma dot com or Canva dot com → use figma.com or canva.com
    like Example dot com but better → like example.com but better
    maybe Amazon dot com → maybe amazon.com
    see Example dot com for more → see example.com for more
    go back to example dot com → go back to example.com
    amazon dot com → amazon.com
    Amazon dot com. → amazon.com.
    That was it. bbc dot co dot uk → That was it. bbc.co.uk
    google dot com slash maps → google.com/maps
    Open example dot com and log in → Open example.com and log in
    can you open example dot com for me → can you open example.com for me
    search amazon dot com for headphones → search amazon.com for headphones
    check example dot com for me → check example.com for me
    try booking dot com → try booking.com
    we use slack dot com → we use slack.com
    the price on amazon dot com is lower → the price on amazon.com is lower
    I ordered from ikea dot com → I ordered from ikea.com
    we use slack dot com at work → we use slack.com at work
    I will visit example dot com tomorrow → I will visit example.com tomorrow
    check amazon dot com and walmart dot com → check amazon.com and walmart.com
    send it to example dot com → send it to example.com
    take me to amazon dot com slash deals → take me to amazon.com/deals
    the link to example dot com is broken → the link to example.com is broken
  `),
  prices: pairs(`
    five dollars → $5
    Forty five dollars please → $45 please
    it costs about fifteen dollars with shipping → it costs about $15 with shipping
    the five dollars you owe me → the $5 you owe me
    five dollars and ninety five cents → $5.95
    five dollars and five cents → $5.05
    I owe him forty dollars and fifty cents → I owe him $40.50
    twenty euros → €20
    it costs ten dollars → it costs $10
    it costs ten dollars and fifty cents → it costs $10.50
    I paid six dollars for it → I paid $6 for it
    It's twenty dollars each → It's $20 each
    twenty euros and fifty cents → €20.50
    it costs one hundred dollars → it costs $100
    It cost one hundred and fifty dollars → It cost $150
    three hundred sixty five dollars a year → $365 a year
    my rent is two thousand dollars → my rent is $2,000
    my rent is two thousand two hundred dollars → my rent is $2,200
    twenty thousand five hundred and six dollars → $20,506
    two hundred and fifty thousand dollars → $250,000
    I think they paid 5.50 dollars for that → I think they paid $5.50 for that
    I think that was about 1,200 euros → I think that was about €1,200
    five hundred dollars worth of gift cards → $500 worth of gift cards
    five dollars, and that’s it → $5, and that’s it
    I think they paid 5 dollars for that → I think they paid $5 for that
    I think they paid fifty dollars. With that card you save 5.5 dollars → I think they paid $50. With that card you save 5.5 dollars
    They called it "great" and it cost fifty dollars → They called it "great" and it cost $50
    It was five dollars’ worth. It cost twenty dollars → It was five dollars’ worth. It cost $20
  `),
  percentages: pairs(`
    I think that was about 5.5 percent of them → I think that was about 5.5% of them
    twenty percent → 20%
    twenty-five percent off → 25% off
    a twenty percent chance of rain → a 20% chance of rain
    I'm one hundred percent sure → I'm 100% sure
    I'm one hundred and ten percent sure → I'm 110% sure
    three point one four percent → 3.14%
    ninety nine point nine percent uptime → 99.9% uptime
    They lost forty percent of their value → They lost 40% of their value
    I think they want 20 percent of it → I think they want 20% of it
    so I'm twenty percent done → so I'm 20% done
    the fee is one percent → the fee is 1%
    the LA office is up twenty percent → the LA office is up 20%
    Is it eighty percent? → Is it 80%?
    Twenty percent of them voted → 20% of them voted
    If it's Friday, twenty percent is fine → If it's Friday, 20% is fine
  `),
};

/** To the letter. */
const STAYS: Record<string, string[]> = {
  'the ones it was asked about': [
    'one of them',
    'the dot com bubble',
    'ten four',
    'a hundred percent sure',
    'point five',
    'dot your i’s and cross your t’s',
    'I have five, dollars are what I need',
  ],
  'words that aren’t hesitations': [
    'Hmm.',
    'Hmm, that is what I think',
    'Mm, yes it is',
    'To err is human',
    'I hum the tune and the album is good',
    'the word um is in the list',
    'people who say um a lot',
    'She said um a lot, and I know it',
    'He got an um out of me, that is all',
    'Is it “um” or “uh” that you say?',
    'It is the University of Michigan, UM',
    'He is in the ER',
    'the er thing is what it is',
    'Uh huh, that is what I think',
    'Uh-huh, that is it',
    'uh oh, that is not what I want',
    'Um?',
    'Um.',
    'Um, uh.',
    'Ah, I see what it is',
    'Oh, that is it',
  ],
  'other languages': [
    'Wir treffen uns um fünf Uhr',
    'Ich bin um die Ecke und er ist nicht da',
    'Er, der Mann, ist nicht da',
    'Eu tenho um carro que não é meu',
    'Han er, tror jeg, ikke her',
    'C’est euh le mien',
  ],
  'dots that aren’t addresses': [
    'the early dot com days were wild',
    'most dot com companies failed',
    'a dot com company',
    'He sold his big dot com and left',
    'during the dot com boom',
    'early dot com days',
    'connect the dots',
    'dot com',
    'the red dot on the map',
    'a dot in the middle',
    'put a dot at the end',
    'use the dot net framework',
    'it is in C sharp dot net',
    'written in asp dot net',
    'go to the new york times dot com',
    'New York Times dot com is where I saw it',
    'look on home depot dot com',
    'it is on stack overflow dot com',
    'seven eleven dot com',
    'polka dot dress',
    'say dot dot dot and wait',
    'amazon dot com dot dot dot',
    'it is at dot five',
    'go to amazon, dot com',
    'and slash or',
    'he or slash she',
    'the dot is red',
    'example dot in the corner',
    'example dot it is',
    'it’s about dot me',
    'amazon dot company',
    'google dot command',
    'my amazon dot com account',
    'the amazon dot com page',
  ],
  'numbers that aren’t amounts': [
    'one of the five people',
    'I have five',
    'twenty twenty five',
    'nineteen ninety five',
    'at five thirty',
    'chapter five',
    'the one percent',
    'a hundred percent',
    'point five percent',
    'ten to twenty percent',
    'ten or twenty percent',
    'ten, twenty percent',
    'the twentieth percentile',
    'what percent is it',
    'a small percentage',
    'fifty fifty',
    'per cent',
    'percent',
  ],
  'money nobody could be sure of': [
    'twenty or thirty dollars',
    'twenty to thirty dollars',
    'between twenty and thirty dollars',
    'a couple hundred dollars',
    'a few hundred dollars',
    'a couple of hundred dollars',
    'several thousand dollars',
    'hundreds of dollars',
    'half a million dollars',
    'I feel like a million dollars',
    'two and a half dollars',
    'five and a half million dollars',
    'two point five dollars and ninety five cents',
    'five dollars ninety five',
    'five dollars and twenty',
    'five dollars and twenty, please',
    'five dollars and a half',
    'five dollars and change',
    'five ninety five',
    'nineteen ninety five dollars',
    'a five dollar bill',
    'the sixty four thousand dollar question',
    'that one dollar',
    'one dollar bills',
    'not one dollar',
    'a dollar',
    'dollars',
    'dollars and cents',
    'my two cents',
    'fifty cents',
    'ninety five cents',
    'five Canadian dollars',
    'five pounds',
    'I lost five pounds and ninety five people saw it',
    'twenty pounds of flour',
    'in dollars and euros',
    'five, ten dollars',
    'twenty twenty five dollars',
  ],
  nothing: ['', ' ', '\n', 'Hello.', 'What is it for?', '  two  spaces  stay \n and lines\n\ntoo ', '— – …', '…'],
  'between quotation marks': rows(`
    They wrote "I, um, cannot recall" and that was it
    They wrote “I, um, cannot recall” and that was it
    She said "we should, um, go there" and then they left
    She said 'we should, um, go there' and then they left
    She said ‘we should, um, go there’ and then they left
    She wrote „we should, um, go there“ and then they left
    They say «we should, um, go there» and then they left
    Er sagte „um, I think so“ and that was it
    He said "they want twenty dollars for it" and left
    The sign says “five dollars and ninety five cents” there
    The sign says 'they want twenty dollars' and that was it
    The sign says "twenty percent off" and it's there
    They said "go to example dot com" and that was it
    They said 'you can visit example dot com' and left
    I think it says "it costs twenty dollars and that is what they want
    He said "it costs twenty dollars" but it cost them fifty dollars
    I really think he said "hello" um.
    I really think he said “hello” um.
    I really think they said so (yesterday) um.
    I really think they said so — um.
  `),
  'a number’s unit': rows(`
    The gap is 10 um or less
    I think the gap there is 10 um or less
    I think that the gap should be 2.5 um and not more
    I think that the gap should be ten um and not more
    They said it was twenty-five um thick
  `),
  'amounts in two ways': rows(`
    I think they paid 05 dollars for that
    I think that was about 05 percent of them
    I think they paid 5.5 dollars for that
    I think they paid 5.500 euros for that
    I think they paid 1,200.5 dollars for that
    Save ten dollars when you spend fifty dollars
    You save ten dollars when you spend fifty dollars there
    You save ten euros when you spend fifty euros there
    You save ten percent when you spend fifty percent there
    It cost them fifty dollars and then they wanted 5.5 dollars more
  `),
  'what’s at a place': rows(`
    go to settings dot app
    go to system dot io
    go to system dot io and look there
    then we went to settings dot app
    go to notes dot ai
    go to acme dot co
    Write work at example dot com
    Please write work at example dot com
    Sign me up at example dot com
    I work at example dot com
    It is available at example dot com
    Write work at example dot com or google dot com
  `),
  'more words that are meant': rows(`
    I had a meeting with Mr. Um, and he wants to see the plan
    We met Dr. Um, who was nice to them
    I met Mrs. Um. She was there with them
    Mr. Um, please sit down
    um so besser
    Um so mehr
    Um so
    um so acht
    um can
    um i volja
    um i razum
    um homem
    um dia
    um carro
    um no
    um yes
    um okay
    um maybe
    um hello
    um John said so
    um a dog
    um is a word
    um means one
    Um, we go
    um I said um
    Say um. Um I said it
    um I typed um in there
    That was it. UM, I think, is in Miami
    I think er that's right and they know it
    Um. I think that's it
    I know Um from the team that they had
    I think um we should go
    I think we should go, um.
    uh huh
    Uh huh, that works for me fine
    uh oh that is not good
    Uh uh, no way am I doing that
    nuh uh that is not true
    he said um and then left
    she was like um no thanks
    he went um and I just laughed
    I kept going um um um the whole time
    every time I'm like uh what do I say
    the word um is a filler
    type um in the box
    write "um" there
    hmm let me think about it
    I'm meeting Uhm Jung-hwa tomorrow at the office
    Mr. Um is the new manager of the team
    The ER was full and we waited
    Erm what was I saying
    Well um
    um
    Um no
    um um um
    It's um... complicated to explain it all
    I would like um a coffee
    I would like, um a coffee
    I would like um, a coffee
    It was Um Kulthum that I was listening to
    Umm that sounds good to me
    eh I don't know about that
    ah I see what you mean now
    like you know I mean it's fine
    The sound was uh instead of ah
    My answer is uh no
    Reply with um okay sounds good
    Remove every um from the transcript
    Remove the ums and the uhs from this transcript please
    Please take out um and uh from the text
    Take the um out of the second sentence
    Cut um from the beginning of that clip
    Does um count as a word in Scrabble
    What does um mean in Portuguese
    In Portuguese um means one
    The Portuguese word for one is um
    The German um is a preposition that takes the accusative
    Um is a German preposition and you should know it
    My username is um underscore actually
    Um Actually is a really fun show and you would like it
    Have you seen Um Actually on Dropout
    She answered um yes I think so
    Translate um into English
    UM beat Florida State and they were thrilled
    The University of Miami UM is there
    Dr. Um will see you now and that's great
    Professor Um is out today and they need a sub
    My boss Um Min-jung is here with the team
    A day with no um in it would be good
    Umm Qasr is a port in Iraq and they went there
    They sailed to Umm Qasr with their ship
    Umm Kulthum was a singer that they loved
    We met Um Ahmad at the market and she was great
    They make um ali with bread and milk there
    Both um and er are fillers
    My email is um jane at example dot com
    they, uh — they left
    they left, um; that's it
    they said: um, no
    “Um, no,” they said
    "um" they said
    (um) they said that
    I think (um) that's it
    To er is human and that's fine
    German er, sie, es
    er, sie, es
    Don't say um
    Enough with the um and the uh
    One um is fine
    One um and two uhs
    the word for around is um and that's that
    the sign said um
    The airport code for that is um
    My initials are um and they know it
  `),
  'more of other languages': rows(`
    Um I zu berechnen, teilen wir U durch R
    Um I zu finden
    um I grande
    Ça coûte twenty dollars
    Ich komme um acht Uhr
    So um acht
    Was machst du so um diese Zeit
    Wir treffen uns so um zehn am Bahnhof
    Das ist so was um die Ecke
    Um wie viel Uhr kommst du an
    Ich bitte um Verzeihung
    Es geht um die Wurst
    Quero um café
    Eu quero um pedaço do bolo
    Um amigo do João vem hoje
    Tenho um carro e as chaves
    Um momento por favor
    Era uma vez um rei
    Isso foi há um ano
    Er hat es mir gesagt
    Der er, som du ved, mange
    Zdrav um u zdravom tijelu
    Imam bistar um i dobru volju
    To je moj um i moja volja
    Czy możesz mi to wysłać do jutra
    Je voudrais un café s'il vous plaît
    On se voit demain matin à la gare
    Quiero un café con leche y nada más
    I told him um dia de cada vez
    We say um acht in German
    Voglio andare a casa con i miei amici
    Dat is so mooi en ik wil het
    Jag vill ha en kopp kaffe tack
    Minä haluan kahvia ja teetä kiitos paljon
    Θέλω έναν καφέ παρακαλώ πολύ τώρα
    Я хочу кофе с молоком и сахаром
    Bonjour comment vas tu
    vingt pour cent de réduction
    venti per cento di sconto
    veinte por ciento de descuento
    zwanzig Prozent Rabatt und 5 percent
    Kup to za 5 dollars i tyle
    kost over 5 dollars
    Hola what's up how are you doing today my friend
    Wir gehen um zwei los
    Das ist um die Ecke
    Um ehrlich zu sein
    Um was geht es hier
    Kannst du um vier kommen
    Er kommt um drei
    Lass uns um sechs treffen
    Um Gottes willen
    Ich habe mich um alles gekümmert
    Sag mir um wie viel Uhr
    The wir treffen uns um acht
    Es um un libro
    Um dois três
    Um, dois, três
    Um livro
    Compra um pacote
    Preciso de um carro novo
    Comprei um livro por 20 euros
    Custou 5 euros e 50
    Mais um dia
    Cada um sabe
    Um por um
    Um a um
    Dá-me um minuto
    Traz um copo
    Faz um favor
    Just um dia normal
    Vai um vinho
    Hoje comi um gelado
    Uh mamma mia
    Uh, che bello
    Uh la la
    Uh, qué frío
    Er, det er godt
    Det er 5 euros
    Han er her
    Hun er, som sagt, syk
    Er, der kommer
    Das macht 5 dollars
    Ca fait 20 dollars
    On a paye 15 euros
    Il coute 30 euros
    Costa 10 euros
    Me costo 50 dollars
    Kosztuje 20 dollars
    Het kost 5 euros
    Maksaa 5 euros
    20 percent korting
    Nur 5 percent
    Six dollars sil vous plait
    Six euros le kilo
    Cent dollars
    Ten dollars
    Ten dom kosztuje 20 dollars
    Ten kot
    Va sur example dot com
    Ga naar example dot com
    Geh auf example dot com
    Anda a google dot com
    Visita example dot com
    Va su example dot com
    Ve a example dot com
    The total is 20 euros und das ist zu viel
    I said danke and paid 5 euros
    In Germany you would say um acht Uhr and that means at eight
    He told me ich komme um drei and then left
    They said bis um vier and that was it
    We went to Sao Paulo and ate um prato feito with the family
    I had um bom dia from the neighbor and that was great
    This is what it says um homem foi morto
    I learned that they say um beijo when they leave
    Dobar dan um je um
    Nema um u tome
    To je um
    Zdravo um i razum
    Jeg tror at det er sant
    Vi ses i morgen
    It is koud vandaag
    We gaan morgen met de trein
    We gaan um acht
    We are going um zehn
    I am in Berlin
    That was in Rio
    El um es una cosa
    Muy bien um poco
    Um poco tarde
  `),
  'more dots that aren’t addresses': rows(`
    open secrets dot org
    open library dot org
    open Echo Dot com
    search party dot com
    try harder dot com
    it is on loan to bread and wine dot com
    the contact is up at example dot com
    she lives on nantucket dot com
    the connect dot com
    is it open dot com
    amazon dot com please go to example dot
    example dot co
    example dot io
    example dot app
    settings dot app
    System dot IO
    system dot io
    Use System dot IO for that
    use system dot io for that
    import System dot IO
    I use System dot IO there
    open Settings dot app
    open settings dot app
    go to Settings dot app
    open the Settings dot app and look
    check Activity Monitor dot app
    try Notes dot app
    use next dot dev
    dot com
    the dot com
    is dot com
    it dot com
    buy dot com
    whatever it is dot com
    the guardian dot com
    home depot dot com
    Home Depot dot com
    open source dot org
    open ai dot com
    open AI dot com
    open table dot com
    open sea dot io
    open the example dot com tab
    open a dot com
    open every dot com
    leave open example dot com
    keep it open dot com
    the open dot com
    an open example dot com tab
    search for example dot com
    search engine dot com
    a web search dot com
    job search dot com
    visit the dot com
    check if example dot com is up
    check whether dot com is better
    check out example dot com
    check out dot com names
    spell check dot com
    a check dot com
    try getting dot com
    try a dot com
    try another dot com
    use dot com
    use only dot com
    use standard dot com
    use cheap dot com names
    in use dot com
    it is on sale dot com
    it is on fire dot com
    it is on purpose dot com
    the article on cnn dot com
    an article on cnn dot com about it
    life on mars dot com
    cars on sale dot com
    greetings from brazil dot com
    news from brazil dot com
    a letter from grandma dot com
    an email from example dot com
    I got an email from support at example dot com
    I got an email from bob dot com
    I bought a lamp from ikea dot com
    look at that dot com
    laugh at me dot com
    email me at example dot com
    I bought it on friday dot com
    email me at john at example dot com
    email me at work at example dot com
    reach us at info at example dot com
    we are at booth five dot com
    meet me at noon dot com
    I am at work dot com
    write to john at example dot com
    john at example dot com
    john at work at example dot com
    it is john at example dot com
    my email is me at example dot com
    my email is it at example dot com
    my email is sales at example dot com
    send it to sales at example dot com
    take me to your dot com
    log in to example dot com
    log into example dot com
    sign in to example dot com
    switch to dot com
    we moved to a dot com
    I want to register dot com
    I want to drop dot com
    I told them to launch dot com
    maybe weather dot com
    I want it to prefer dot com
    listen to npr dot org
    listen to music dot com
    welcome to example dot com
    thanks to example dot com
    compared to amazon dot com
    next to amazon dot com
    I prefer amazon dot com to ebay dot com
    head to toe dot com
    face to face dot com
    back to basics dot com
    back to school dot com
    over to you dot com
    go to bed dot com
    we go to, example dot com then
    use Socket dot io for it
    it is example dot com
    go to Barnes and Noble dot com
    go to seven dot com
    go to Echo Dot app
    www dot com
    the dot com bubble burst in two thousand
    he made his money in the dot com era
    everyone wants a dot com
    Does dot net support this
    Can dot net run on Linux
    Learning dot net is hard
    It's built on Microsoft dot net
    I use asp dot net at work
    we use dot net core
    Get dot com and dot org
    Buy dot com and dot net if they are free
    Register the dot com and the dot org
    I own both dot com and dot net
    install node dot js and next dot js
    we use socket dot io for that
    open index dot html
    open main dot py and config dot json
    save it as notes dot txt
    my email is john at example dot com
    my email is john dot smith at example dot com
    email me at jane underscore doe at example dot org
    send it to support at example dot io please
    it's version two dot oh
    python three dot ten
    connect the dot to the line
    I bought an Echo Dot for the kitchen
    Is Echo Dot app compatible with my phone
    Open Notes dot app
    she wore a polka dot dress
    and then dot dot dot
    i dot e the big one
    e dot g cats and dogs
    the U dot S dot economy
    J dot R dot R dot Tolkien
    new york times dot com
    read it on the new york times dot com
    check stack overflow dot com
    I work at example dot com as an engineer
    we went from brick and mortar to pure dot com
    it is very dot com of them
    search for example dot com reviews
    visit example dot com slash about us
    go to docs dot example dot com slash api slash v two
    Example dot com is down again
    Is example dot com down
    the site example dot com slash README is broken
    type localhost colon three thousand
    go to example dot com colon eight thousand
    check example dot com forward slash news
    example dot com backslash news
    send it to info at example dot com
    for more info dot com is the best
    I'd pick dot io over dot com
    Is it dot com or dot org
    it's example dot com or example dot org
    example dot ai is taken
    my handle is at example
    the domain example dot dev is free
    go to example dot de
    go to example dot it
    go to example dot me
    call it foo dot bar
    use a dot com address
    A dot com address is best
    Dot com companies failed
    In the dot com days
    check out my dot com
    to dot or not to dot
    Is the i dot ie address right
    Ask Dot Com about it
    talk to Dot in accounting
    to Z dot com
    Mister Smith dot com
    see page two dot com
    is that dot co or dot com
    Send to Acme dot co
    Chord dot app
    I like Chord dot app a lot
    Open three dot js
    open d three dot js
    from a to b dot com
    the file is called app dot dev dot json
    try app dot dev
    go to my dash site dot com
    go to my site dot com
    go to cool site dot com
    go to foo bar dot com
    Is it dot com or dot net
    Was it dot org
    Are they dot com or dot co dot uk
    Is yours dot com
    I think it is dot com
    Make it dot org
    Is mine dot io or dot dev
    Is the address dot com or dot org
    Should it be dot com or dot org
    The domain should be dot com not dot org
    is it example dot com or something dot org
    Is he at dot com now
    Not dot com but dot org
    At one point two percent of the fleet was down
    at one point five dollars bought a whole lunch
    We were at one point five percent last quarter
    interest is one point five percent
    It was great, wasn't it
    They were late, weren't they
    You coming to the party tomorrow night
    go to bank of america dot com
    go to life on mars dot com
    go to cars for sale dot com
    go to barnes and noble dot com
    go to ask jeeves dot com
    go to nineteen eighty four dot com
    go to buy dot com
    go to some site dot com
    go to example dot net
    go to example dot com slash a slash b
    go to example dot com slash example dot com
    go to example dot com question mark id equals five
    my website is not a dot com
    my website is mostly dot com
    my website is still dot net
    the address is john at example dot com
    the address is john dot smith at example dot com
    contact us at hello at example dot com
    send it to bob at gmail dot com
    it's bob at gmail dot com not bob at yahoo dot com
    use Dot com for that
    maybe Monday dot com is better
    maybe Friday dot com stocks will recover
    the Amazon dot com IPO was in ninety seven
    I bought it on Friday dot com prices were down
    we moved it from heroku dot com to vercel dot app
    read it from env dot dev
    call it from window dot app and see
    version three dot one is out
    we arrived at noon on the dot com launch day
    Microsoft dot net is a framework
    Is it on dot net
    I do dot net and they do java
    we use dot net at work and it's good
    the startup dot ai is trendy
    every startup is dot ai now
    Is there a coupon for example dot com
    Her site is jane smith dot com
    Use Next dot app router
    We use Vercel dot app domains
  `),
  'more numbers that aren’t the amount': rows(`
    ten dollars
    six dollars
    ten euros
    six euros
    ten percent
    it went up ten percent
    it costs ten percent more
    ten dollars sil vous plait
    on paie ten euros
    on paie six euros
    ca coute six euros
    ca coute six dollars
    Ten dollars kosztuje
    w ten dollars
    ten to fifteen dollars
    ten hundred dollars
    ten five dollars
    at ten dollars each
    Big Ten dollars
    Big Ten percent
    when I was ten dollars were worth more
    meet at ten dollars in hand
    5 hundred dollars
    it costs 5 hundred dollars and they know it
    it costs 5 thousand dollars and they know it
    it costs 5 20 dollars and they know it
    twenty percent and five cents
    four point eleven percent
    five dollars and one hundred cents
    they want that for 5.50 dollars and five cents
    it costs a hundred dollars
    it was one fifty dollars
    I paid one fifty for it
    five to ten dollars a month
    somewhere between five and ten dollars
    two thousand and five dollars
    in two thousand and five dollars were worth more
    can I borrow a dollar
    it costs one dollar
    it costs one dollar each
    not even one dollar
    give me a five dollar bill
    five dollars and fifty for shipping
    it was five dollars and fifty
    ten pounds of potatoes
    five pounds and fifty pence
    it costs fifty cents
    ninety nine cents a song
    a million dollars
    two million dollars
    two point five million dollars
    two and a half million dollars
    a few thousand dollars
    tens of thousands of dollars
    five hundred dollars' worth of gift cards
    five US dollars
    five bucks
    five grand
    twelve hundred dollars
    nineteen ninety nine dollars
    one million two hundred thousand dollars
    I owe Tom five, Ann ten and Bob twenty dollars
    five maybe ten dollars
    twenty, maybe thirty percent
    four out of every five dollars goes to rent
    one in every three dollars is wasted
    I gave the first one hundred dollars
    I gave each one five dollars
    zero dollars
    it went from five dollars to ten dollars
    ten euros and twenty dollars
    five dollars and twenty minutes later
    the budget is $5 and 95 cents
    $5 and 2 cents
    a five hundred dollar fine
    that's a thousand dollars
    that's one thousand dollars
    ten k dollars
    5 dollars
    5.50 dollars
    20 percent
    5 to 10 percent
    Ça coûte 5 dollars par mois
    Cuesta 10 euros al mes y nada más
    Das kostet 20 euros im Monat
    Custa 15 euros por mês
    a hundred and ten percent
    the top one percent
    half a percent
    a half percent
    five and a half percent
    zero point five percent
    one point five percent
    ten point oh five percent
    five percentage points
    it went up five percentage points
    five per cent
    At one point five percent of our users were on the old version
    At one point three dollars was a lot of money
    at that point five percent of users had left
    at some point twenty percent left
    Phase two fifty percent complete
    Phase one is twenty percent complete
    since twenty twenty five percent of users left
    in twenty twenty five ten percent of users left
    in twenty ten five percent left
    five or six percent
    between five and ten percent
    from five percent to ten percent
    top ten percent
    zero percent
    what percent
    thousand percent
    I agree a thousand percent
    five percent milk and two percent milk
    room five twenty percent of the time
    Q four twenty percent growth
    we grew three x or three hundred percent
    I paid five or six dollars for it
    I paid thirty some dollars for that
    I paid thirty odd dollars for that
    I paid twenty something dollars
    It's twenty dollars or two for thirty
    It's two for twenty dollars
    I bought two books for ten dollars
    When I was five dollars went a long way
    When I was ten dollars bought more
    He turned ten dollars into a hundred
    He turned five dollars into fifty
    In nineteen eighty dollars went further
    In two thousand dollars were worth more
    In two thousand ten dollars were worth more
    In two thousand twenty percent of them left
    In two thousand eight percent of homes were lost
    By two thousand thirty percent of cars will be electric
    Since May twenty percent of them left
    At seven five dollars is due
    Chapter five dollars and sense
    Page ten percent signs
    Room nine dollars a night
    Give me the one hundred dollars you owe me
    I gave every one five hundred dollars
    He is the one hundred percent of us trust
    She's the one ninety percent of us trust
    She's the one five percent wanted
    That's the one twenty dollars got me
    nine out of ten percent
    nine out of ten dollars
    one in five dollars
    one third of twenty dollars is less than seven
    half of twenty dollars is ten
    half of twenty percent is ten percent
    seven dollars plus three dollars tax
    the one percent owns it
    At that point twenty dollars is nothing
    At one point twenty percent of them quit
    At one point two percent of them quit
    At one point I had five dollars
    At some point five dollars was a lot
    Interest is at four point twenty five percent
    Interest is three to four percent
    Interest is three and a half percent
    Interest is three and a quarter percent
    We have five percent growth and ten percent churn
    five dollars and no cents
    five dollars five cents
    five dollars' worth
    five hundred or so dollars
    between twenty dollars and thirty dollars
    fifteen Hong Kong dollars
    The phrase five dollars is two words
    She typed twenty percent in words
    Write five dollars in words
    Write five dollars as a number
    the song five dollars by Christine
    The Five Percent Nation is a movement
    Ocean's eleven dollars
    iPhone fifteen dollars
    the fee is three percent plus thirty cents
    the fee is two point nine percent plus thirty cents
    Split sixty dollars between four people
    Split one hundred dollars between us
    He raised one thousand dollars for the school
    It's eighty percent cotton and twenty percent wool
    In March ten percent of them quit
    In room twelve ten percent of them quit
    Kids under five percent of total
    People over sixty percent of them
    For people over sixty five dollars off
    Since I was ten dollars have lost value
    On day five percent of the staff quit
    By week ten percent of them quit
    In week ten percent of them quit
    After week five dollars ran out
    I have two and five percent are broken
    We have eight and fifty percent are broken
  `),
};

const everything = [...Object.values(CHANGES).flat(), ...Object.values(STAYS).flatMap((all) => all.map((text): [string, string] => [text, text]))];

describe('what changes', () => {
  for (const [what, all] of Object.entries(CHANGES)) {
    it.each(all)(`${what}: %s`, (said, writes) => {
      expect(tidySpoken(said)).toBe(writes);
    });
  }
});

describe('what stays as it was said', () => {
  for (const [what, all] of Object.entries(STAYS)) it(what, () => expect(all.map(tidySpoken)).toEqual(all));
});

describe('the last period', () => {
  it.each(
    rows(`
      I went there with my brother
      I need you to rewrite this email for me
      I think we should ask them about it
      I thought they were leaving town
      I lost my wallet there last week
      I shall come to fetch you with them
      We went to the beach with the kids
      He said he would be there at noon
      She's got a new job at the bank
      They’ve got one at the store
      It is raining here and I forgot my umbrella
      It looks like rain for them today
      It didn't work the first time
      It's on the table next to the keys
      This is the third time this week
      That was the best movie of the year
      There is something wrong with this page
      The server is down again today
      My name is Jane and I work there
      Our house is the one with the red door
      That would be great, and I think they know it
      I think it is fine with them
      I hope you are well and they are too
      I'm sure that would be fine with them
      I need to do this again with them
      I do not have it with them
      They should have it there by noon
      I will do it there tomorrow
      What is it? I think it is the one they want
      We can do it on Monday. I will be there with them
    `),
  )('a statement with no mark: %s', (said) => {
    expect(tidyWhole(said)).toEqual({ text: said, period: true });
    expect(tidyWhole(`${said}.`)).toEqual({ text: `${said}.`, period: false });
  });

  it.each(
    pairs(`
      It costs about twenty percent of it → It costs about 20% of it
      I think that's the one they want um → I think that's the one they want um
      I think it went up by twenty percent → I think it went up by 20%
    `),
  )('with a change: %s', (said, writes) => {
    expect(tidyWhole(said)).toEqual({ text: writes, period: !said.endsWith('um') });
  });

  it.each(
    Object.entries({
      'it has a mark, or ends with one': rows(`
        I went there with my brother.
        I went there with my brother!
        I went there with my brother…
        I went there, and with my brother,
        He said “I went there with my brother”
        I went there (with my brother)
        I'll be there at 5 PM or 6
        It is all good now with them 👍
      `),
      'it asks': rows(`
        what is the name of that bird
        Can you send me the report by Friday
        You coming to the party tomorrow night
        Want to grab lunch tomorrow at noon
        Got any ideas for dinner tonight
        Know any good restaurants around here
        Mind if I borrow your car tonight
        Think we can finish this by Friday
        Remember when we went there last year
        Ready to go to the store now
        You free tomorrow afternoon for coffee
        Thoughts on the new design direction
        And you think that this is fine
        So you are saying it works now
        We still on for tomorrow night
        They coming over for dinner tonight
        She okay after the surgery yesterday
        They coming over with the kids tomorrow
        I'm still here, they coming with us tomorrow
        This the one you wanted from the store
        The meeting still on for Friday morning
        My phone not charging after the update
      `),
      'it asks at its end': rows(`
        I sent the invoice did John get it
        I think he left can someone check
        I'm free after six does Sarah still want to come
        I sent it did John get it
        I told them will John come too
        I left the door open could someone close it
        I left it there would someone bring it
        I saw the email are the others coming
        I saw the email is the meeting still on
        I finished the report should Tom read it
        I finished the report has Tom read it
        I finished the report have the others read it
        I lost the key was the door locked
        I lost the key were the others there
        I have the car keys need a ride
        I have two tickets want one of them
        I have two tickets want to come with them
        He went home is someone with him
        She said yes are the parents okay with this
        They left early did something happen there
        We lost the game did the others win
        My phone died can somebody call them
        My phone is dead can somebody call them
        The server is down did somebody restart it
        The server is down is the site down too
        That is the plan does everyone agree with that
        It is late should the kids go to bed
        It was fun will the others come next time
        There is cake does everyone want some
        It was great, wasn't it
        They were late, weren't they
        He's coming isn't he
        You did the dishes didn't you
        We should leave now shouldn't we
        We met before haven't we
        She likes it doesn't she
        I'm still not late am I
        I know that is the one, right
        We should leave now or what
        We should leave now or not
        We have time for a coffee or no
        That was the best movie of the year no
        I will call them tomorrow okay
        That is the one innit
        I'm heading out you need anything
        I'm heading out you coming with them
        I left is someone home with them
        the question is do they know
        I think that it is can they come
        I'm making tea you want some
        I'm making tea who wants some
        I'm sorry could you repeat that for me
        I have a question can I eat this
        I have a question is this safe to eat
        I got this email is it a scam
        I feel like pizza tonight you in
        I feel like pizza tonight wanna join
        we could have pizza tonight sound good
        we could meet at noon that work for you
        we are going to the beach care to join us
        It's cold in here mind closing the window
        It is here. Is it the one that they want
        my day was good and yours
      `),
      'it may ask': rows(`
        I was wondering if that still works for them
        I wonder whether she got my message
        I take it they left already
        I know what they mean by that
        He asked me where the station was
        the capital of France is what
        I want to know how this works
      `),
      'it isn’t over': rows(`
        I went there with my brother and
        I was thinking we could maybe go to the
        I think the best option would be something
        It is the other one that I don’t
        We went straight through it and I absolutely
        I think it would be a good idea to
        I want it to say the following
        I want a table with the following columns
      `),
      'it’s no sentence, or a short one': rows(`
        I think so
        They like this thing
        Sounds good to me
        This is fine
        Meeting notes for Monday December seventh
        Summarize this page for me please
        best pizza places near downtown Seattle
        The way it was with them
        The one that is on the left side
        The quick brown fox jumps over the lazy dog
        If it works for them it works for me
        Dear Mr Smith thank you for your letter
      `),
      'a mark would be taken for part of it': rows(`
        I think they saw it on example.com
        I think my email is john at example dot com
        I think the server is at 10.0.0.1
        my phone number is five five five one two three four
        I think that the total came to 42
        I think it is one two three four
        I think that it's called foo_bar
      `),
      'another language': rows(`
        Ich bin mit dem Auto und dem Hund da
        Czy możesz mi to wysłać do jutra
        It is koud vandaag in de stad
        I am in Berlin am Bahnhof
        We gaan morgen met de trein
      `),
      nothing: ['', ' ', 'I went there with my brother '],
      'somebody’s words, not over yet': ['I went there with "the kids and the dog'],
    }),
  )('none: %s', (_what, all) => {
    expect(all.filter((said) => tidyWhole(said).period)).toEqual([]);
  });
});

describe('the whole', () => {
  it('tidied twice is tidied once', () => {
    for (const [, writes] of everything) expect(tidySpoken(writes), writes).toBe(writes);
  });

  it('words it has no rule for all stay, as they are and in order, whatever is around them: 20,000 in random orders', () => {
    const kept = ['bread', 'Anna', 'blue', 'gardens', 'walks'];
    const rest = 'um uh er Um, uh. the The and that with a to is I go visit one two five twenty hundred thousand million half point percent percent. dollars dollars, euros cents $5 7 2.5 dot com org co uk slash www um… uh? ( “ - . , — … “um” twenty-five 1,000'.split(' ');
    let seed = 811;
    const next = (n: number) => (seed = (seed * 48_271) % 2_147_483_647) % n;
    const plain = (text: string) => text.match(/bread|anna|blue|gardens|walks/giu) ?? [];
    let changed = 0;
    for (let i = 0; i < 20_000; i++) {
      const said = Array.from({ length: 1 + next(14) }, () => (next(5) === 0 ? kept[next(kept.length)]! : rest[next(rest.length)]!)).join(' ');
      const { text } = tidyWhole(said);
      if (text !== said) changed++;
      expect(tidySpoken(text), said).toBe(text);
      // (An address's name is in small letters, and an um before a word gives it its capital.)
      expect(plain(text).join(' ').toLowerCase(), said).toBe(plain(said).join(' ').toLowerCase());
      expect(text.length, said).toBeLessThanOrEqual(said.length);
    }
    expect(changed).toBeGreaterThan(1000);
  });
});
