Feature: Starting a thread in the web client
  A new thread begins as an empty page with a message box. The page has a place
  for a project and for a model, and the thread itself is made only when the
  user sends the first message.

  Background:
    Given the web client is open on the character "ada"

  Rule: The thread is made by its first message

    Scenario Outline: Opening the page for a new thread
      When the user <way>
      Then a page for a new thread with ada opens, with its message box ready
      And no thread has been made

      Examples:
        | way                                               |
        | presses the + at the top of the sidebar           |
        | presses Ctrl+Shift+O                              |
        | chooses New thread in the menu of a project's row |

    Scenario: The first message makes the thread
      Given the page for a new thread is open
      When the user sends "Water the beans tomorrow"
      Then a thread is made and opened, and the message is sent there
      And the thread is called "New thread" until Shore has given it a title

    Scenario: Shore can't make the thread
      Given Shore refuses to make a thread
      When the user sends the first message
      Then the user is told why
      And the message stays in the message box, and nothing has been sent

    Scenario: Sending the first message more than once
      When the user presses Enter several times on the first message
      Then one thread is made, with the message in it once

    Scenario: What was typed on the page is kept
      Given the user has typed a first message on the page for a new thread and not sent it
      When the user opens another thread and comes back to the page
      Then the message is still in the message box

  Rule: A new thread belongs to the project the user started it from

    Scenario Outline: Where the page was opened from
      Given ada has a project "House"
      When the user opens the page for a new thread from <place>
      Then the page is for <project>

      Examples:
        | place                           | project             |
        | the page of the project "House" | the project "House" |
        | a thread in the project "House" | the project "House" |
        | a thread in no project          | no project          |

    Scenario: Choosing a project on the page
      Given the user has typed a first message on the page for a new thread
      When the user chooses the project "House" on the page
      Then the page is for the project "House", with the message in its message box

    Scenario: The chosen project has a draft already
      Given a first message was left unsent on the page for a new thread in the project "House"
      When the user chooses "House" on the page after typing another message
      Then the message box has the new message first and the older one below it
      And it has the files of both

  Rule: The model of a new thread can be chosen before it starts

    Scenario Outline: The model that is offered
      Given <what is set>
      When the user opens the page for a new thread
      Then the page names <model>

      Examples:
        | what is set                                                  | model                |
        | the thread "Garden" is open, with a model of its own         | ada's default model  |
        | the new thread is for the project "House", which has a model | the model of "House" |

    Scenario: Choosing a model for the new thread
      When the user chooses a model on the page and sends the first message
      Then the new thread has that model
      And the next page for a new thread starts from the default again
